package dev.pictor.video

import android.content.Context
import android.media.MediaExtractor
import android.media.MediaFormat
import android.net.Uri

/**
 * One prepared source: a video decoder, and the audio clock it follows.
 *
 * Deliberately one clip. Multi-clip seams, overlays and export are later work,
 * and building for them now would mean designing the public API before the
 * measurements that are supposed to inform it.
 *
 * The extractors are separate instances on purpose. One `MediaExtractor` can
 * only hold one read position, and video and audio are read at different rates
 * and seek independently — sharing it would make each seek disturb the other.
 */
internal class PictorVideoPlayer private constructor(
    private val video: VideoDecoder,
    private val lane: PresentationLane,
    private val audio: AudioClock?,
    val durationUs: Long,
) {
    val width get() = video.width
    val height get() = video.height
    val rotation get() = video.rotation
    val frameRate get() = video.frameRate
    val sampleRate get() = audio?.sampleRate ?: 0
    val hasAudio get() = audio != null

    @Volatile private var released = false
    @Volatile var rateSupported = true; private set

    fun play() {
        if (released) return
        audio?.play()
    }

    fun pause() {
        if (released) return
        audio?.pause()
    }

    /**
     * Seek both streams.
     *
     * Video first: it bumps the generation synchronously, so by the time this
     * returns nothing decoded for the old position can be drawn — even though
     * the decode itself is still in flight.
     */
    fun seekTo(positionUs: Long) {
        if (released) return
        val target = positionUs.coerceIn(0, if (durationUs > 0) durationUs else Long.MAX_VALUE)
        video.seekTo(target)
        audio?.seekTo(target)
    }

    fun setRate(rate: Float) {
        if (released) return
        rateSupported = audio?.setRate(rate) ?: true
    }

    /** The native ready queue this session publishes into. */
    fun sessionId(): Long = video.session

    /** Isolation stage. Debug-only; production always runs the full path. */
    fun setStage(stage: Int) {
        video.stage = stage
    }

    /** Where the authoritative clock is, so the decoder can pace itself. */
    fun setPosition(positionUs: Long) {
        if (!released) video.positionUs = positionUs
    }

    fun acquireFrame(): VideoDecoder.Frame? = if (released) null else video.acquireFrame()

    fun releaseFrame(slot: Int) {
        if (!released) video.releaseFrame(slot)
    }

    /**
     * Snapshot of the audio clock, cached so the two numeric reads agree.
     *
     * `LongArray` rather than a bridge object: this is polled once per frame,
     * and allocating a native-backed map at that rate was the dominant source
     * of native-heap growth.
     */
    @Volatile private var lastStamp: LongArray? = null

    fun sampleAudioFramePosition(): Long {
        if (released) return -1
        val stamp = audio?.timestamp()
        lastStamp = stamp
        return stamp?.get(0) ?: -1
    }

    fun lastAudioNanoTime(): Long = lastStamp?.get(1) ?: -1

    fun generation(): Int = video.generation

    fun stats(): Map<String, Any> {
        val p = video.decodePercentiles()
        return mapOf(
            "decoded" to video.decodedCount.get(),
            "dropped" to video.droppedCount.get(),
            "decodeP50Us" to p[0],
            "decodeP90Us" to p[1],
            "decodeP95Us" to p[2],
            "decodeP99Us" to p[3],
            "generation" to video.generation,
            "paced" to video.pacedCount.get(),
            "decoderPositionUs" to video.positionUs,
            "lastQueuedPtsUs" to video.lastQueuedPtsUs,
            "imagesAcquired" to video.imagesAcquired.get(),
            "imagesClosed" to video.imagesClosed.get(),
            "buffersAcquired" to video.buffersAcquired.get(),
            "buffersReleased" to video.buffersReleased.get(),
            "outputBuffersReleased" to video.outputBuffersReleased.get(),
            "heldCount" to video.heldCount(),
            "laneId" to video.laneId,
            "laneGeneration" to video.laneGeneration,
            "lanesBusy" to PresentationPool.busyCount(),
            "lanesOpen" to PresentationPool.laneCount(),
            "peakHeld" to video.peakHeld.get(),
            "poolSize" to video.poolSize,
            "nativeHeapBytes" to android.os.Debug.getNativeHeapAllocatedSize(),
            "outputWhilePaced" to video.outputWhilePaced.get(),
            "inputCallbacks" to video.inputCallbacks.get(),
            "outputCallbacks" to video.outputCallbacks.get(),
            "retainedInput" to video.retainedInputCount(),
            "leadBudgetUs" to video.leadBudgetUs(),
            "sessionId" to video.session,
            "acquireLatencyUs" to (
                if (video.acquireLatencyCount.get() == 0L) 0L
                else video.acquireLatencySumNs.get() / video.acquireLatencyCount.get() / 1000
            ),
            "lastError" to video.lastError,
            "ptsSource" to video.ptsSource,
            "seekTargetUs" to video.seekTargetUs,
            "seekApplied" to video.seekApplied,
            "seekInputFed" to video.seekInputFed,
            "seekFirstOutputPtsUs" to video.seekFirstOutputPtsUs,
        )
    }

    /**
     * Explicit, idempotent teardown.
     *
     * Audio first so nothing is heard past the moment the picture stops, then
     * video. Both release on their own threads and wait, bounded.
     */
    /**
     * End the session, leaving the lane intact.
     *
     * The extractor, audio track and native ring go; the lane's codec, reader
     * and buffers stay, which is what lets the next session reuse the imported
     * images instead of importing new ones into a `dispose()` that does not
     * work.
     */
    fun release() {
        if (released) return
        released = true
        audio?.release()
        video.unbind()
        PresentationPool.release(lane)
    }

    companion object {
        /**
         * Open a local source.
         *
         * Throws with a readable reason rather than returning null: "no video
         * track in <uri>" is something a host can show a user, whereas a null
         * handle is a puzzle three call sites away.
         */
        fun prepare(context: Context, uriString: String, maxImages: Int = 0): PictorVideoPlayer {
            val uri = Uri.parse(uriString)

            val videoExtractor = MediaExtractor()
            videoExtractor.setDataSource(context, uri, null)
            val videoTrack = selectTrack(videoExtractor, "video/")
            if (videoTrack < 0) {
                videoExtractor.release()
                throw IllegalArgumentException("no video track in $uriString")
            }
            videoExtractor.selectTrack(videoTrack)
            val videoFormat = videoExtractor.getTrackFormat(videoTrack)

            var durationUs = 0L
            if (videoFormat.containsKey(MediaFormat.KEY_DURATION)) {
                durationUs = videoFormat.getLong(MediaFormat.KEY_DURATION)
            }

            // The decoder owns the session, so it is created before the clock.
            // The lane is process-scoped: matched to this clip's geometry if one is
            // already free with it, rebuilt only when nothing fits.
            val poolSize = if (maxImages > 0) maxImages else VideoDecoder.DEFAULT_MAX_IMAGES
            val lane = PresentationPool.acquire(
                videoFormat.getInteger(MediaFormat.KEY_WIDTH),
                videoFormat.getInteger(MediaFormat.KEY_HEIGHT),
                poolSize,
            )
            // The decoder outlives the session; binding is what attaches this
            // source to it without dropping the codec's surface connection.
            val decoderTmp = lane.decoder ?: VideoDecoder(lane).also { lane.decoder = it }
            decoderTmp.bind(videoExtractor, videoTrack, videoFormat)
            val audio = openAudio(context, uri, decoderTmp.session)

            val decoder = decoderTmp
            // Loops start here, after both objects are fully constructed.
            decoder.start()
            audio?.start()
            return PictorVideoPlayer(decoder, lane, audio, durationUs)
        }

        /** Audio is optional: a silent clip is a clip, not a failure. */
        private fun openAudio(context: Context, uri: Uri, session: Long): AudioClock? {
            val extractor = MediaExtractor()
            return try {
                extractor.setDataSource(context, uri, null)
                val track = selectTrack(extractor, "audio/")
                if (track < 0) {
                    extractor.release()
                    null
                } else {
                    extractor.selectTrack(track)
                    AudioClock(extractor, extractor.getTrackFormat(track), session)
                }
            } catch (_: Throwable) {
                runCatching { extractor.release() }
                null
            }
        }

        private fun selectTrack(extractor: MediaExtractor, prefix: String): Int {
            for (i in 0 until extractor.trackCount) {
                val mime = extractor.getTrackFormat(i).getString(MediaFormat.KEY_MIME) ?: continue
                if (mime.startsWith(prefix)) return i
            }
            return -1
        }
    }
}
