package dev.pictor.video

import android.content.Context
import android.net.Uri
import android.os.Handler
import android.os.Looper
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.PlaybackParameters
import androidx.media3.common.Player
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.video.VideoFrameMetadataListener

/**
 * Playback, by Media3.
 *
 * ExoPlayer owns decoding, buffering, audio focus, A/V synchronisation, seeking,
 * speed and lifecycle. Pictor owns the document, the timeline and the Skia
 * composition, and this class is only the translation between them.
 *
 * That division is the point of the change. The custom `MediaCodec`/`AudioTrack`
 * backend reached one-frame synchronisation, and cost several slices on codec
 * pacing, buffer ownership, async-flush races and a GL memory leak — none of
 * which is Pictor's problem, and none of which accumulates the per-device
 * workarounds ExoPlayer already carries.
 *
 * Video goes to the persistent `SurfaceTexture` from [VideoSurface], so the
 * renderer keeps one external texture and one `SkImage` for the whole session.
 *
 * **No Media3 type leaves this class.** The module exposes numbers and strings;
 * `ExoPlayer`, `MediaItem` and the rest stop here.
 */
internal class Media3Player private constructor(
    private val player: ExoPlayer,
    val widthHint: Int,
    val heightHint: Int,
) {
    @Volatile
    private var released = false

    /** Everything ExoPlayer is touched from is its own application thread. */
    private val main = Handler(Looper.getMainLooper())

    /**
     * Publishes the position anchor, on the player's thread.
     *
     * One re-posted Runnable, never a fresh lambda. 50 ms is far coarser than a
     * frame and that is fine: consumers extrapolate between anchors rather than
     * asking the player, which is what keeps the render path free of a thread
     * hop.
     */
    private val anchorPump = object : Runnable {
        override fun run() {
            if (released) return
            PlaybackAnchor.publish(
                PlaybackAnchor.Sample(
                    positionUs = player.currentPosition * 1000,
                    monotonicNs = System.nanoTime(),
                    rate = player.playbackParameters.speed,
                    playing = player.isPlaying,
                    buffering = player.playbackState == Player.STATE_BUFFERING,
                    discontinuity = false,
                    generation = FrameClock.generation,
                ),
            )
            durationUs = if (player.duration == C.TIME_UNSET) 0L else player.duration * 1000
            ended = player.playbackState == Player.STATE_ENDED
            ready = player.playbackState == Player.STATE_READY
            videoWidth = player.videoSize.width
            videoHeight = player.videoSize.height
            main.postDelayed(this, ANCHOR_INTERVAL_MS)
        }
    }

    private fun startAnchor() {
        main.post(anchorPump)
    }

    /**
     * Report source failures. Registered on the player's thread after
     * construction, because it writes this instance's fields.
     *
     * Without it a failed source is invisible: the player simply stops, and the
     * state reads exactly like an idle player nobody asked to do anything. That
     * is how a dead endpoint looked in the remote gate — behaviour that was
     * correct and entirely unreported.
     */
    private fun attachErrorListener() {
        main.post {
            if (released) return@post
            player.addListener(
                object : Player.Listener {
                    override fun onPlayerError(error: PlaybackException) {
                        errorCount += 1
                        errorCode = error.errorCode
                        errorMessage = "${error.errorCodeName}: ${error.message ?: ""}"
                        // Media3's own classification, which is the only honest
                        // basis for retrying: a network drop recovers, a
                        // malformed container will fail identically forever.
                        errorRecoverable =
                            error.errorCode == PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED ||
                            error.errorCode == PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT ||
                            error.errorCode == PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS
                    }
                },
            )
        }
    }

    private fun onPlayer(block: ExoPlayer.() -> Unit) {
        if (released) return
        if (Looper.myLooper() == Looper.getMainLooper()) {
            player.block()
        } else {
            main.post { if (!released) player.block() }
        }
    }

    fun play() = onPlayer { play() }

    fun pause() = onPlayer { pause() }

    fun seekTo(positionUs: Long) {
        // Before the seek, not after: frames already queued belong to the
        // position being left, and pairing one with the new clip time would
        // publish a position that never existed.
        FrameClock.bump()
        onPlayer { seekTo(positionUs / 1000) }
    }

    fun setRate(rate: Float) = onPlayer { playbackParameters = PlaybackParameters(rate) }

    /**
     * A snapshot, for a throttled read. Never called per frame.
     *
     * Positions are microseconds, because that is Pictor's unit; Media3 works
     * in milliseconds and the conversion belongs here rather than in JS.
     */
    /**
     * A snapshot for a throttled read. **Never blocks.**
     *
     * Reads the anchor the player's own thread publishes rather than posting
     * and waiting. The old version held a latch, which put a thread hop inside
     * anything that called it — including the synchronisation measurement.
     */
    fun state(): Map<String, Any> {
        if (released) return mapOf("released" to true)
        val anchor = PlaybackAnchor.latest()
        val counters = FrameClock.counters()
        val granularity = PlaybackAnchor.granularity()
        return mapOf(
            "positionUs" to PlaybackAnchor.positionAt(System.nanoTime()),
            "anchorPositionUs" to anchor.positionUs,
            "durationUs" to durationUs,
            "playing" to anchor.playing,
            "buffering" to anchor.buffering,
            "ended" to ended,
            "ready" to ready,
            "rate" to anchor.rate,
            "width" to videoWidth,
            "height" to videoHeight,
            "generation" to counters[4],
            "queueDepth" to FrameClock.depth(),
            "overflowed" to counters[0],
            "unpaired" to counters[1],
            "stale" to counters[2],
            "queueHighWater" to counters[3],
            "threads" to threadCount(),
            "nativeHeapBytes" to android.os.Debug.getNativeHeapAllocatedSize(),
            "coalesced" to counters[5],
            "anchorPublications" to granularity.publications,
            "anchorChanges" to granularity.changes,
            "anchorMaxStepUs" to granularity.maxStepUs,
            "anchorMeanStepUs" to
                (if (granularity.changes > 0) granularity.totalStepUs / granularity.changes else 0L),
            "anchorMaxStaleNs" to granularity.maxStaleNs,
            "errorCount" to errorCount,
            "errorCode" to errorCode,
            "errorMessage" to errorMessage,
            "errorRecoverable" to errorRecoverable,
            "released" to false,
        )
    }

    /**
     * Ask the player to try the source again.
     *
     * `prepare()` after an error is Media3's documented recovery: it re-resolves
     * the source and resumes from the current position, so a network source that
     * went away and came back needs nothing else. Recoverable errors are the
     * only ones worth retrying — a malformed container will fail identically
     * however many times it is asked — so callers decide, using [errorRecoverable].
     */
    fun retry() {
        onPlayer {
            clearError()
            prepare()
        }
    }

    /** A new attempt owns its own outcome; the previous failure is not it. */
    private fun clearError() {
        errorCode = 0
        errorMessage = ""
        errorRecoverable = false
    }

    // Written on the player's thread, read anywhere. Cheap fields the anchor
    // does not carry.
    @Volatile private var durationUs: Long = 0
    @Volatile private var errorCode = 0
    @Volatile private var errorMessage = ""
    @Volatile private var errorRecoverable = false
    @Volatile private var errorCount = 0L
    @Volatile private var ended = false
    @Volatile private var ready = false
    @Volatile private var videoWidth = 0
    @Volatile private var videoHeight = 0

    /**
     * Point the existing player at another source, without rebuilding it.
     *
     * `stop` + `clearMediaItems` + `setMediaItem` + `prepare` is the documented
     * reuse path. Whether it actually resets session state, or accumulates,
     * is the question heap attribution answers — so it exists to be measured,
     * not because reuse is assumed better.
     */
    fun rebind(uriString: String) {
        FrameClock.bump()
        clearError()
        val done = java.util.concurrent.CountDownLatch(1)
        main.post {
            runCatching {
                player.stop()
                player.clearMediaItems()
                player.setMediaItem(MediaItem.fromUri(Uri.parse(uriString)))
                player.prepare()
            }
            done.countDown()
        }
        done.await(RELEASE_TIMEOUT_MS, java.util.concurrent.TimeUnit.MILLISECONDS)
    }

    /** End the source but keep the player, for the reuse configurations. */
    fun stopKeepingPlayer() {
        FrameClock.bump()
        val done = java.util.concurrent.CountDownLatch(1)
        main.post {
            runCatching {
                player.stop()
                player.clearMediaItems()
            }
            done.countDown()
        }
        done.await(RELEASE_TIMEOUT_MS, java.util.concurrent.TimeUnit.MILLISECONDS)
    }

    /** Live thread count, for leak attribution. Diagnostics only. */
    fun threadCount(): Int = Thread.getAllStackTraces().size

    /** Explicit, on the player's own thread. Never from a finalizer. */
    fun release() {
        if (released) return
        released = true
        val latch = java.util.concurrent.CountDownLatch(1)
        main.post {
            // Listener off before the surface, surface before the player.
            // Media3 takes a non-null listener, so a no-op replaces ours
            // rather than clearing it — the player is about to go anyway, and
            // this stops FrameClock being fed during teardown.
            runCatching {
                player.setVideoFrameMetadataListener { _, _, _, _ -> }
            }
            runCatching { player.setVideoSurface(null) }
            runCatching { player.release() }
            main.removeCallbacks(anchorPump)
            FrameClock.bump()
            PlaybackAnchor.reset()
            latch.countDown()
        }
        latch.await(RELEASE_TIMEOUT_MS, java.util.concurrent.TimeUnit.MILLISECONDS)
    }

    companion object {
        private const val RELEASE_TIMEOUT_MS = 2_000L

        /**
         * How often the position anchor is refreshed.
         *
         * Coarser than a frame on purpose: consumers extrapolate between
         * anchors, so this only bounds drift, and a tighter interval would buy
         * nothing but wake-ups.
         */
        private const val ANCHOR_INTERVAL_MS = 50L

        /**
         * Build a player rendering into the registered presentation surface.
         *
         * The surface has to exist first: it is created on the UI runtime,
         * where Skia's GL context lives, and only then handed here.
         */
        fun create(
            context: Context,
            uriString: String,
            /** Configuration 1 of heap attribution: a player with no output. */
            attachSurface: Boolean = true,
        ): Media3Player {
            val surface = if (attachSurface) {
                VideoSurface.currentSurface()
                    ?: throw IllegalStateException(
                        "no presentation surface: create the external texture before preparing",
                    )
            } else {
                null
            }
            // A new source invalidates every queued frame.
            FrameClock.bump()
            val built = java.util.concurrent.CompletableFuture<ExoPlayer>()
            Handler(Looper.getMainLooper()).post {
                val player = ExoPlayer.Builder(context).build()
                player.setAudioAttributes(
                    AudioAttributes.Builder()
                        .setUsage(C.USAGE_MEDIA)
                        .setContentType(C.AUDIO_CONTENT_TYPE_MOVIE)
                        .build(),
                    // Media3 handles audio focus, which the custom backend
                    // never did.
                    true,
                )
                // The clip's presentation time only exists here. It is paired
                // with the renderer's frames positionally, which holds because
                // this fires immediately before each frame is released to the
                // surface and `onFrameAvailable` follows in the same order.
                player.setVideoFrameMetadataListener(
                    VideoFrameMetadataListener { presentationTimeUs, releaseTimeNs, _, _ ->
                        FrameClock.offer(presentationTimeUs, releaseTimeNs)
                    },
                )
                if (surface != null) player.setVideoSurface(surface)
                player.setMediaItem(MediaItem.fromUri(Uri.parse(uriString)))
                player.prepare()
                built.complete(player)
            }
            val player = built.get(5, java.util.concurrent.TimeUnit.SECONDS)
            return Media3Player(player, 0, 0).also {
                it.startAnchor()
                it.attachErrorListener()
            }
        }
    }
}
