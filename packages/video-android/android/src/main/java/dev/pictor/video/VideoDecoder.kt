package dev.pictor.video

import android.graphics.ImageFormat
import android.hardware.HardwareBuffer
import android.media.Image
import android.media.ImageReader
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.os.Handler
import android.os.HandlerThread
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong

/**
 * Video decode: MediaCodec into an ImageReader, frames handed out as
 * AHardwareBuffer addresses.
 *
 * Two things this deliberately does NOT do, both learned from the Skia
 * binding's crash:
 *
 *  - Nothing here runs from a finalizer, a destructor or a GC callback.
 *    Everything is explicit and happens on [thread], a plain Java thread that
 *    is inherently JNI-attached. `~RNSkAndroidVideo` calling JNI from Hermes'
 *    GC thread is precisely the abort this design avoids by never owning
 *    native resources behind a garbage-collected wrapper.
 *  - Nothing decodes on the caller's thread. [seekTo] is asynchronous;
 *    the UI thread never waits on a decode loop.
 *
 * **Buffer ownership.** An [Image] acquired from the reader owns a
 * HardwareBuffer. We keep the Image alive in [held] keyed by a slot id, and
 * hand JS the buffer address. The Image is closed — and the buffer released —
 * only in [releaseFrame], [flush] or [release]. Every path that removes a slot
 * closes it exactly once; nothing else may.
 */
internal class VideoDecoder(
    private val extractor: MediaExtractor,
    private val trackIndex: Int,
    format: MediaFormat,
) {
    val width: Int = format.getInteger(MediaFormat.KEY_WIDTH)
    val height: Int = format.getInteger(MediaFormat.KEY_HEIGHT)
    val rotation: Int =
        if (format.containsKey(MediaFormat.KEY_ROTATION)) format.getInteger(MediaFormat.KEY_ROTATION) else 0
    val frameRate: Int =
        if (format.containsKey(MediaFormat.KEY_FRAME_RATE)) format.getInteger(MediaFormat.KEY_FRAME_RATE) else 0

    /**
     * Decoded frames waiting to be handed out. Bounded by the reader itself.
     *
     * The usage flag is not optional. Without `USAGE_GPU_SAMPLED_IMAGE` the
     * buffer is allocated for the codec's own consumption, and Skia's
     * `MakeImageFromNativeBuffer` throws "Failed to convert NativeBuffer to
     * SkImage" — the buffer exists and its address is valid, but nothing can
     * sample it. That overload is API 29, which is what sets this package's
     * floor.
     */
    private val reader: ImageReader = ImageReader.newInstance(
        width,
        height,
        ImageFormat.PRIVATE,
        MAX_IMAGES,
        HardwareBuffer.USAGE_GPU_SAMPLED_IMAGE,
    )

    private val codec: MediaCodec =
        MediaCodec.createDecoderByType(format.getString(MediaFormat.KEY_MIME)!!)

    private val thread = HandlerThread("pictor-video-decode").apply { start() }
    private val handler = Handler(thread.looper)

    /**
     * Presentation times, in render order.
     *
     * `Image.timestamp` came back as 0 on this path, so every frame claimed to
     * belong at the start of the clip and none was ever chosen. The codec knows
     * the right answer at render time; ImageReader delivers in the same order,
     * so a FIFO pairs them without trusting a field whose units and origin are
     * not guaranteed.
     */
    private val pendingPts = ArrayDeque<Long>()

    /** Slot id → the Image whose buffer JS is currently borrowing. */
    private val held = HashMap<Int, Image>()
    private val nextSlot = AtomicInteger(1)

    /** Bumped by seek and release; frames from an older one are discarded. */
    @Volatile var generation: Int = 1; private set

    /**
     * The authoritative playhead, written by the audio clock through JS.
     *
     * Decoding is paced against this. Without it MediaCodec decodes the whole
     * file in a fraction of a second; the ImageReader holds [MAX_IMAGES]
     * buffers, so every frame but the last few is overwritten in the queue
     * before it can be taken, and playback shows the end of the clip while
     * audio is still near the start.
     */
    @Volatile var positionUs: Long = 0

    @Volatile private var inputDone = false
    @Volatile private var released = false
    @Volatile private var pendingSeekUs: Long = -1

    val decodedCount = AtomicLong(0)
    val droppedCount = AtomicLong(0)
    /** Times the pacing gate held the decoder, for diagnosing a stall. */
    val pacedCount = AtomicLong(0)
    /** Decode durations in microseconds, for the percentile report. */
    private val decodeSamples = ArrayList<Long>(4096)

    init {
        codec.configure(format, reader.surface, null, 0)
        codec.start()
        pump()
    }

    /** Keep the decoder fed. Re-posts itself; never blocks a caller. */
    private fun pump() {
        if (released) return
        handler.post {
            if (released) return@post
            try {
                step()
            } catch (_: IllegalStateException) {
                // Codec flushed underneath us by a concurrent seek. The seek
                // re-primes the pipeline, so dropping this step is correct.
            }
            pump()
        }
    }

    /**
     * How far ahead of the playhead to decode.
     *
     * Deep enough to absorb a decode stall and fill the ring, shallow enough
     * that the reader never overflows: at 30fps this is six frames against
     * [MAX_IMAGES] buffers. A deeper lead overruns the queue, and the frames it
     * discards are what desynchronised the pts pairing above.
     */
    private val maxLeadUs = 200_000L

    private fun step() {
        val seek = pendingSeekUs
        if (seek >= 0) {
            pendingSeekUs = -1
            positionUs = seek
            lastQueuedPtsUs = seek
            applySeek(seek)
            return
        }

        // Pace against the clock. `lastQueuedPtsUs` is what has been *fed in*,
        // which leads what has been rendered, so this bounds the whole pipeline.
        if (lastQueuedPtsUs - positionUs > maxLeadUs) {
            pacedCount.incrementAndGet()
            Thread.sleep(PACING_SLEEP_MS)
            return
        }

        if (!inputDone) {
            val inputId = codec.dequeueInputBuffer(0)
            if (inputId >= 0) {
                val buffer = codec.getInputBuffer(inputId)!!
                val size = extractor.readSampleData(buffer, 0)
                if (size < 0) {
                    codec.queueInputBuffer(inputId, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
                    inputDone = true
                } else {
                    val sampleTime = extractor.sampleTime
                    codec.queueInputBuffer(inputId, 0, size, sampleTime, 0)
                    lastQueuedPtsUs = sampleTime
                    extractor.advance()
                }
            }
        }

        val info = MediaCodec.BufferInfo()
        val startedAt = System.nanoTime()
        val outputId = codec.dequeueOutputBuffer(info, DEQUEUE_TIMEOUT_US)
        if (outputId >= 0) {
            // `render = true` pushes the frame into the ImageReader surface.
            // Its presentation time is carried on the BufferInfo, not the Image,
            // so it is recorded before the buffer is released to the surface.
            synchronized(pendingPts) { pendingPts.addLast(info.presentationTimeUs) }
            codec.releaseOutputBuffer(outputId, true)
            decodedCount.incrementAndGet()
            synchronized(decodeSamples) {
                if (decodeSamples.size < MAX_SAMPLES) {
                    decodeSamples.add((System.nanoTime() - startedAt) / 1_000)
                }
            }
        }
    }

    /**
     * A decoded frame, or null.
     *
     * The Image is retained until [releaseFrame]; the caller borrows only the
     * address. Returning the buffer address rather than the Image keeps the
     * ownership question answerable in one place — this class.
     */
    fun acquireFrame(): Frame? {
        if (released) return null
        val image: Image = try {
            reader.acquireNextImage() ?: return null
        } catch (_: IllegalStateException) {
            // More images acquired than the reader allows: JS is not releasing.
            // Dropping is better than throwing into the render loop.
            return null
        }
        val buffer: HardwareBuffer? = image.hardwareBuffer
        if (buffer == null) {
            image.close()
            droppedCount.incrementAndGet()
            return null
        }
        val address = nativeBufferAddress(buffer)
        if (address == 0L) {
            // Nothing usable to hand across; keeping the Image would leak a
            // reader slot for a frame that can never be drawn.
            image.close()
            droppedCount.incrementAndGet()
            return null
        }
        val slot = nextSlot.getAndIncrement()
        synchronized(held) { held[slot] = image }
        // Prefer the image's own timestamp. MediaCodec stamps the surface with
        // the buffer's presentationTimeUs on render, so this is exact and — unlike
        // the FIFO — cannot drift when the reader discards a frame. The FIFO
        // remains as a fallback for sources where it comes back zero.
        val stamped = image.timestamp
        if (stamped > 0) {
            synchronized(pendingPts) { pendingPts.removeFirstOrNull() }
            val slotId = nextSlot.getAndIncrement()
            synchronized(held) { held[slotId] = image }
            ptsSource = "image"
            return Frame(slotId, address, stamped / 1_000, generation, width, height)
        }
        ptsSource = "fifo"
        val ptsUs = synchronized(pendingPts) {
            // Re-align before pairing. The FIFO gains an entry per *rendered*
            // frame, but the reader silently discards frames when its queue is
            // full, so the two drift apart and old timestamps get paired with
            // new images — video that looks correct while reporting a
            // three-second lag, and a drift metric that measures nothing.
            //
            // The reader can hold at most MAX_IMAGES undelivered images, so any
            // excess beyond that belongs to frames that no longer exist.
            while (pendingPts.size > MAX_IMAGES) pendingPts.removeFirst()
            pendingPts.removeFirstOrNull()
        } ?: 0L
        return Frame(slot, address, ptsUs, generation, width, height)
    }

    @Volatile var lastQueuedPtsUs: Long = 0; private set
    /** Which timestamp source the last frame used, for the diagnostics row. */
    @Volatile var ptsSource: String = "none"; private set

    /** Hand one frame back. Idempotent: an unknown slot is not an error. */
    fun releaseFrame(slot: Int) {
        val image = synchronized(held) { held.remove(slot) } ?: return
        image.close()
    }

    /**
     * Seek, asynchronously.
     *
     * The generation is bumped **here, synchronously**, so that every frame
     * already decoded or in flight is stale the instant the caller returns —
     * before any of them can be drawn. The decode work happens on [thread].
     */
    fun seekTo(positionUs: Long) {
        generation += 1
        flush()
        pendingSeekUs = positionUs
    }

    private fun applySeek(positionUs: Long) {
        extractor.seekTo(positionUs, MediaExtractor.SEEK_TO_PREVIOUS_SYNC)
        codec.flush()
        codec.start()
        inputDone = false
        // Decode forward to the target without rendering, so the first frame
        // shown after a seek is the requested one rather than the keyframe
        // before it. Bounded so a corrupt file cannot spin here forever.
        var guard = 0
        val info = MediaCodec.BufferInfo()
        while (guard++ < MAX_SEEK_FRAMES) {
            val inputId = codec.dequeueInputBuffer(DEQUEUE_TIMEOUT_US)
            if (inputId >= 0) {
                val buffer = codec.getInputBuffer(inputId)!!
                val size = extractor.readSampleData(buffer, 0)
                if (size < 0) {
                    codec.queueInputBuffer(inputId, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
                    inputDone = true
                    break
                }
                val sampleTime = extractor.sampleTime
                codec.queueInputBuffer(inputId, 0, size, sampleTime, 0)
                extractor.advance()
                if (sampleTime >= positionUs) break
            }
            val outputId = codec.dequeueOutputBuffer(info, DEQUEUE_TIMEOUT_US)
            if (outputId >= 0) {
                // Discard: these precede the seek target.
                codec.releaseOutputBuffer(outputId, false)
            }
        }
    }

    /** Drop everything currently held. Callers must have bumped the generation. */
    fun flush() {
        synchronized(pendingPts) { pendingPts.clear() }
        val images = synchronized(held) {
            val all = held.values.toList()
            held.clear()
            all
        }
        for (image in images) image.close()
        droppedCount.addAndGet(images.size.toLong())
        while (true) {
            val image = try { reader.acquireNextImage() } catch (_: IllegalStateException) { null } ?: break
            image.close()
        }
    }

    fun decodePercentiles(): LongArray {
        val copy = synchronized(decodeSamples) { decodeSamples.toLongArray() }
        if (copy.isEmpty()) return longArrayOf(0, 0, 0, 0)
        copy.sort()
        fun at(q: Double) = copy[minOf(copy.size - 1, (q * copy.size).toInt())]
        return longArrayOf(at(0.50), at(0.90), at(0.95), at(0.99))
    }

    /**
     * Explicit teardown, on the decode thread.
     *
     * Ordered so nothing outlives what it points into: stop feeding, release
     * every borrowed buffer, then the codec, reader and extractor. The thread
     * is quit last, and only after the work posted to it has run.
     */
    fun release() {
        if (released) return
        released = true
        generation += 1
        val done = java.util.concurrent.CountDownLatch(1)
        handler.post {
            try {
                flush()
                runCatching { codec.stop() }
                runCatching { codec.release() }
                runCatching { reader.close() }
                runCatching { extractor.release() }
            } finally {
                done.countDown()
            }
        }
        // Bounded: a wedged codec must not hang the caller for ever.
        done.await(RELEASE_TIMEOUT_MS, java.util.concurrent.TimeUnit.MILLISECONDS)
        thread.quitSafely()
    }

    /**
     * A borrowed buffer.
     *
     * [address] is an `AHardwareBuffer*`, valid only while this decoder still
     * holds the owning Image — that is, until [releaseFrame] is called with
     * [slot]. It crosses to JS as a decimal string and becomes a BigInt there.
     */
    internal data class Frame(
        val slot: Int,
        val address: Long,
        val ptsUs: Long,
        val generation: Int,
        val width: Int,
        val height: Int,
    )

    private companion object {
        init { System.loadLibrary("pictor_video") }

        /** Implemented in `cpp/pictor_video.cpp`; Java cannot get this address. */
        @JvmStatic external fun nativeBufferAddress(buffer: HardwareBuffer): Long

        /**
         * Deeper than everything JS can hold at once.
         *
         * The JS queue keeps 3 and drains 2 per tick, so a reader of 4 left the
         * codec one slot and `acquireNextImage` failed with "tried to acquire
         * more than maxImages buffers" — decoding stalled and nothing drew.
         * This must stay comfortably above `DEFAULT_FRAME_CAPACITY + MAX_DRAIN`.
         */
        const val MAX_IMAGES = 8
        const val DEQUEUE_TIMEOUT_US = 2_000L
        const val MAX_SEEK_FRAMES = 600
        const val MAX_SAMPLES = 20_000
        const val RELEASE_TIMEOUT_MS = 1_500L
        /** Idle wait when the decoder is far enough ahead. One frame at 60fps. */
        const val PACING_SLEEP_MS = 16L
    }
}
