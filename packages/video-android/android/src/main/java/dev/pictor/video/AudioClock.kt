package dev.pictor.video

import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioTimestamp
import android.media.AudioTrack
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.os.Handler
import android.os.HandlerThread

/**
 * Clip audio, and the clock everything else follows.
 *
 * This is the piece the whole Android adapter exists for. Skia's binding plays
 * audio through a `MediaPlayer` whose position it never reads, so video time is
 * derived from wall-clock deltas and drifts without bound. Here the audio
 * device is asked, several times a second, what it has actually played — and
 * that answer is the playhead.
 *
 * [timestamp] returns AudioTrack's own `(framePosition, nanoTime)` pair
 * unchanged. Turning it into a position is arithmetic, and arithmetic belongs
 * in `src/clock.ts` where it can be tested in Node rather than inferred from a
 * device.
 *
 * Decode and playback run on [thread]. Nothing here is reachable from a
 * finalizer; [release] is explicit and runs on that same thread.
 */
internal class AudioClock(
    private val extractor: MediaExtractor,
    format: MediaFormat,
    /** The native session this clock publishes into, so the UI runtime can read it. */
    private val session: Long,
) {
    val sampleRate: Int = format.getInteger(MediaFormat.KEY_SAMPLE_RATE)
    private val channelCount: Int = format.getInteger(MediaFormat.KEY_CHANNEL_COUNT)

    private val codec: MediaCodec =
        MediaCodec.createDecoderByType(format.getString(MediaFormat.KEY_MIME)!!)

    private val channelMask =
        if (channelCount >= 2) AudioFormat.CHANNEL_OUT_STEREO else AudioFormat.CHANNEL_OUT_MONO

    private val minBuffer = AudioTrack.getMinBufferSize(
        sampleRate,
        channelMask,
        AudioFormat.ENCODING_PCM_16BIT,
    ).coerceAtLeast(MIN_BUFFER_FLOOR)

    private val track: AudioTrack = AudioTrack.Builder()
        .setAudioAttributes(
            AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_MEDIA)
                .setContentType(AudioAttributes.CONTENT_TYPE_MOVIE)
                .build(),
        )
        .setAudioFormat(
            AudioFormat.Builder()
                .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                .setSampleRate(sampleRate)
                .setChannelMask(channelMask)
                .build(),
        )
        .setBufferSizeInBytes(minBuffer * BUFFER_MULTIPLIER)
        .setTransferMode(AudioTrack.MODE_STREAM)
        .build()

    private val thread = HandlerThread("pictor-audio").apply { start() }
    private val handler = Handler(thread.looper)
    private val stamp = AudioTimestamp()
    /** Scratch for codec→track transfer. Grown on demand, never per buffer. */
    private var transfer = ByteArray(0)

    @Volatile private var released = false
    @Volatile private var playing = false
    @Volatile private var inputDone = false

    /**
     * Frames written before the most recent flush.
     *
     * `AudioTrack.getTimestamp()` counts from the last flush, not from the
     * start of the media, so a seek would otherwise report a position near zero
     * and drag the whole timeline back with it.
     */
    @Volatile private var baseFrames: Long = 0

    init {
        codec.configure(format, null, null, 0)
        codec.start()
    }

    /**
     * One Runnable, re-posted. Not a fresh lambda per iteration.
     *
     * The recursive `handler.post { … }` form allocated a new closure and a new
     * Message for every pass, hundreds of times a second on each of two
     * threads. Memory growth tracked loop rate rather than decode work.
     */
    private val loop = object : Runnable {
        override fun run() {
            if (released) return
            var delay = 0L
            try {
                delay = step()
            } catch (_: IllegalStateException) {
                // Flushed by a concurrent seek; the seek re-primes the pipeline.
            }
            if (delay > 0) handler.postDelayed(this, delay) else handler.post(this)
        }
    }

    /**
     * Begin the loop. **Explicit, and called after construction.**
     *
     * Not from `init`. Kotlin initialises properties in declaration order, and
     * an `init` block that ran before `loop` was assigned posted a null
     * Runnable — the whole pipeline silently did nothing while every control
     * still reported success. Making the start a call the factory has to make
     * puts the ordering where it can be seen.
     */
    fun start() {
        if (!released) handler.post(loop)
    }

    /** Returns how long to wait before the next pass. Zero means immediately. */
    private fun step(): Long {
        // Paused: nothing to feed. Waiting beats spinning on an idle looper.
        if (!playing) return IDLE_SLEEP_MS

        if (!inputDone) {
            val inputId = codec.dequeueInputBuffer(0)
            if (inputId >= 0) {
                val buffer = codec.getInputBuffer(inputId)!!
                val size = extractor.readSampleData(buffer, 0)
                if (size < 0) {
                    codec.queueInputBuffer(inputId, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
                    inputDone = true
                } else {
                    codec.queueInputBuffer(inputId, 0, size, extractor.sampleTime, 0)
                    extractor.advance()
                }
            }
        }

        val info = MediaCodec.BufferInfo()
        val outputId = codec.dequeueOutputBuffer(info, DEQUEUE_TIMEOUT_US)
        if (outputId >= 0) {
            val out = codec.getOutputBuffer(outputId)
            if (out != null && info.size > 0) {
                // Reused, not allocated per buffer. At ~43 buffers a second a
                // fresh array each time is pure churn on a hot path.
                if (transfer.size < info.size) transfer = ByteArray(info.size)
                val bytes = transfer
                out.position(info.offset)
                out.get(bytes, 0, info.size)
                // Blocking write, on our own thread. Back-pressure from the
                // audio device is what paces the whole pipeline, and it is the
                // reason this must never run on the UI thread.
                track.write(bytes, 0, info.size, AudioTrack.WRITE_BLOCKING)
            }
            codec.releaseOutputBuffer(outputId, false)
        }
        publishAnchor()
        return 0
    }

    /**
     * Publish the device's own account of what has been played.
     *
     * Straight into native state, so the UI runtime reads the playhead without
     * a bridge call and without JS running per frame. The extrapolation between
     * reports happens there too — this only supplies the anchor.
     */
    private fun publishAnchor() {
        if (released || !playing || session == 0L) return
        if (!track.getTimestamp(stamp)) return
        val frames = baseFrames + stamp.framePosition
        nativeSetAudioAnchor(session, frames * 1_000_000 / sampleRate, stamp.nanoTime)
    }

    /**
     * `(framePosition, nanoTime)` from the audio device, or null.
     *
     * Null before the device has played enough to have an opinion — the caller
     * holds its previous position rather than inventing one.
     */
    fun timestamp(): LongArray? {
        if (released || !playing) return null
        if (!track.getTimestamp(stamp)) return null
        return longArrayOf(baseFrames + stamp.framePosition, stamp.nanoTime)
    }

    fun play() {
        if (released || playing) return
        playing = true
        track.play()
        if (session != 0L) nativeSetPaused(session, false, positionUs())
    }

    /** Best current position, from the last device report. */
    private fun positionUs(): Long =
        if (track.getTimestamp(stamp)) (baseFrames + stamp.framePosition) * 1_000_000 / sampleRate
        else baseFrames * 1_000_000 / sampleRate

    fun pause() {
        if (released || !playing) return
        val at = positionUs()
        playing = false
        track.pause()
        if (session != 0L) nativeSetPaused(session, true, at)
    }

    /**
     * Move to [positionUs].
     *
     * The track is flushed so nothing already queued is heard after the jump,
     * and [baseFrames] absorbs the counter reset so reported positions stay on
     * the media's own timeline rather than restarting at zero.
     */
    fun seekTo(positionUs: Long) {
        if (released) return
        val wasPlaying = playing
        playing = false
        track.pause()
        track.flush()
        baseFrames = positionUs * sampleRate / 1_000_000
        // The playhead moves the instant the caller asks, not when audio
        // catches up: a scrub must not show the position it just left.
        if (session != 0L) {
            nativeSetPaused(session, true, positionUs)
            if (wasPlaying) nativeSetPaused(session, false, positionUs)
        }
        handler.post {
            if (released) return@post
            runCatching {
                extractor.seekTo(positionUs, MediaExtractor.SEEK_TO_CLOSEST_SYNC)
                codec.flush()
                codec.start()
                inputDone = false
            }
        }
        if (wasPlaying) {
            playing = true
            track.play()
        }
    }

    /**
     * Playback rate.
     *
     * Returns false when the device refuses the rate, so the caller can report
     * that honestly rather than letting audio and video diverge silently.
     */
    fun setRate(rate: Float): Boolean {
        if (released) return false
        return runCatching {
            track.playbackParams = track.playbackParams.setSpeed(rate)
            if (session != 0L) nativeSetRate(session, rate.toDouble())
            true
        }.getOrDefault(false)
    }

    /** Explicit teardown on the audio thread. Never from a finalizer. */
    fun release() {
        if (released) return
        released = true
        playing = false
        val done = java.util.concurrent.CountDownLatch(1)
        handler.post {
            try {
                runCatching { track.pause() }
                runCatching { track.flush() }
                runCatching { track.release() }
                runCatching { codec.stop() }
                runCatching { codec.release() }
            } finally {
                done.countDown()
            }
        }
        done.await(RELEASE_TIMEOUT_MS, java.util.concurrent.TimeUnit.MILLISECONDS)
        thread.quitSafely()
    }

    private companion object {
        init { System.loadLibrary("pictor_video") }

        @JvmStatic external fun nativeSetAudioAnchor(id: Long, anchorUs: Long, anchorNanos: Long)
        @JvmStatic external fun nativeSetPaused(id: Long, paused: Boolean, pausedAtUs: Long)
        @JvmStatic external fun nativeSetRate(id: Long, rate: Double)

        const val DEQUEUE_TIMEOUT_US = 2_000L
        const val MIN_BUFFER_FLOOR = 8 * 1024
        /** Wait while paused, rather than spinning the looper. */
        const val IDLE_SLEEP_MS = 16L
        /** Enough slack that a scheduling hiccup does not underrun the track. */
        const val BUFFER_MULTIPLIER = 4
        const val RELEASE_TIMEOUT_MS = 1_500L
    }
}
