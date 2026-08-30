package dev.pictor.video

import android.content.Context
import android.net.Uri
import android.os.Handler
import android.os.Looper
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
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
    fun state(): Map<String, Any> {
        if (released) return mapOf("released" to true)
        val snapshot = HashMap<String, Any>()
        val latch = java.util.concurrent.CountDownLatch(1)
        main.post {
            snapshot["positionUs"] = player.currentPosition * 1000
            snapshot["durationUs"] =
                if (player.duration == C.TIME_UNSET) 0L else player.duration * 1000
            snapshot["playing"] = player.isPlaying
            snapshot["buffering"] = player.playbackState == Player.STATE_BUFFERING
            snapshot["ended"] = player.playbackState == Player.STATE_ENDED
            snapshot["ready"] = player.playbackState == Player.STATE_READY
            snapshot["rate"] = player.playbackParameters.speed
            snapshot["width"] = player.videoSize.width
            snapshot["height"] = player.videoSize.height
            snapshot["generation"] = FrameClock.generation
            snapshot["queueDepth"] = FrameClock.depth()
            latch.countDown()
        }
        latch.await(STATE_TIMEOUT_MS, java.util.concurrent.TimeUnit.MILLISECONDS)
        snapshot["released"] = false
        return snapshot
    }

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
            FrameClock.bump()
            latch.countDown()
        }
        latch.await(RELEASE_TIMEOUT_MS, java.util.concurrent.TimeUnit.MILLISECONDS)
    }

    companion object {
        private const val STATE_TIMEOUT_MS = 500L
        private const val RELEASE_TIMEOUT_MS = 2_000L

        /**
         * Build a player rendering into the registered presentation surface.
         *
         * The surface has to exist first: it is created on the UI runtime,
         * where Skia's GL context lives, and only then handed here.
         */
        fun create(context: Context, uriString: String): Media3Player {
            val surface = VideoSurface.currentSurface()
                ?: throw IllegalStateException(
                    "no presentation surface: create the external texture before preparing",
                )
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
                player.setVideoSurface(surface)
                player.setMediaItem(MediaItem.fromUri(Uri.parse(uriString)))
                player.prepare()
                built.complete(player)
            }
            val player = built.get(5, java.util.concurrent.TimeUnit.SECONDS)
            return Media3Player(player, 0, 0)
        }
    }
}
