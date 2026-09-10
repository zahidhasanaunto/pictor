package dev.pictor.video

import android.content.Context
import android.net.Uri
import android.os.Handler
import android.os.Looper
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.exoplayer.ExoPlayer
import org.json.JSONObject

/**
 * Plays one prepared mix, and nothing else.
 *
 * ## Why a second player rather than a second track on the first
 *
 * The video player renders into a persistent external-OES surface and carries a
 * playlist of clips, each with its own speed. The mix is a single continuous
 * file covering the whole timeline, already re-timed — its position *is* the
 * global timeline position, with no window index and no per-item rate. Feeding
 * it to the video player would mean a playlist whose items disagree about what
 * their positions mean.
 *
 * So this is deliberately small: one item, no surface, no playlist.
 *
 * ## Timeline position, not player position
 *
 * A caller asks for a global timeline microsecond and gets one back. That is
 * the only coordinate the two players share, and it is what makes drift
 * measurable — [state] reports the mix's own position alongside the wall clock
 * it was sampled at, so a monitor compares two timestamps rather than
 * accumulating deltas that drift by construction.
 *
 * ## Nothing here interprets the document
 *
 * No gain, no fades, no speed. All of that was compiled into the file by
 * [AudioMixer] from the same program an export uses. This player's whole job is
 * to be at the right position.
 */
internal class PreviewAudioPlayer private constructor(private val player: ExoPlayer) {

    @Volatile private var released = false

    /** Everything ExoPlayer is touched from is its own application thread. */
    private val main = Handler(Looper.getMainLooper())

    /**
     * The mix's position, published rather than fetched.
     *
     * `ExoPlayer` may only be read from the application thread, so a caller
     * asking from anywhere else pays a thread hop *inside the measurement* —
     * the position arrives from later than the moment it is compared against.
     * The video player already solves this by publishing an anchor; the mix
     * publishes one on the same clock so the two can simply be subtracted.
     */
    @Volatile var anchor: Anchor = Anchor(0, 0, false, false, 0, 1f)
        private set

    data class Anchor(
        val positionUs: Long,
        val monotonicNs: Long,
        val playing: Boolean,
        val ready: Boolean,
        val epoch: Long,
        /**
         * The speed this player is actually running at.
         *
         * Published rather than assumed. The mix covers global project time
         * with every clip's speed already compiled in, so it must run at the
         * preview rate alone — never at the current clip's 2x or 0.5x. An
         * anchor extrapolated at 1.0 while the player runs at anything else
         * reports an offset that is partly its own arithmetic, which is the
         * one kind of error a synchronisation gate cannot see.
         */
        val rate: Float,
    )

    /** One re-posted Runnable, never a fresh lambda. */
    private val anchorPump = object : Runnable {
        override fun run() {
            if (released) return
            anchor = Anchor(
                positionUs = player.currentPosition * 1000,
                monotonicNs = System.nanoTime(),
                playing = player.isPlaying,
                ready = player.playbackState == Player.STATE_READY,
                epoch = epoch,
                rate = player.playbackParameters.speed,
            )
            // The same cadence the video player's anchor uses. 25 ms was
            // chosen for resolution and is being tested as a suspect for the
            // renderer stall: two players posting to one looper is twice the
            // main-thread traffic the editor had before music existed.
            // Off in the bisect configuration that excludes it. The pump is
            // one of four things music adds to the main looper.
            if (PreviewConfig.positionPump) main.postDelayed(this, 50)
        }
    }

    @Volatile private var lastError: String? = null

    /**
     * The epoch this player belongs to.
     *
     * A caller stamps every start and seek. A callback or a state read carrying
     * an older epoch is from a mix that has since been replaced, and acting on
     * it would move the picture to match audio that is no longer playing.
     */
    @Volatile var epoch: Long = 0
        private set

    private fun onPlayer(block: ExoPlayer.() -> Unit) {
        if (released) return
        if (Looper.myLooper() == Looper.getMainLooper()) player.block()
        else main.post { if (!released) player.block() }
    }

    fun load(uriString: String, epoch: Long) {
        this.epoch = epoch
        lastError = null
        PreviewTrace.record("audio.load") { JSONObject().put("epoch", epoch) }
        // A new file has its own seek cost; carrying the old estimate forward
        // would aim the first correction at the wrong place.
        PreviewTrace.resetDrift()
        onPlayer {
            setMediaItem(MediaItem.fromUri(Uri.parse(uriString)))
            prepare()
        }
    }

    fun play(epoch: Long) {
        if (!PreviewConfig.startMix) return
        // A start for an epoch that has already been superseded is dropped
        // rather than played: the alternative is audio from the previous edit.
        PreviewTrace.record("audio.play") {
            JSONObject().put("epoch", epoch).put("current", this.epoch)
                .put("accepted", epoch == this.epoch)
        }
        if (epoch != this.epoch) return
        onPlayer { play() }
    }

    fun pause() {
        PreviewTrace.mark("audio.pause")
        onPlayer { pause() }
    }

    fun seekTo(positionUs: Long, epoch: Long) {
        PreviewTrace.record("audio.seek") {
            JSONObject().put("toUs", positionUs).put("epoch", epoch)
                .put("current", this.epoch).put("accepted", epoch == this.epoch)
        }
        if (epoch != this.epoch) return
        onPlayer { seekTo(positionUs / 1000) }
    }

    /**
     * Playback rate.
     *
     * Normally 1: clip speed is already compiled into the mix, so re-applying
     * it here would apply it twice. It exists for the preview-rate control,
     * which is a property of watching rather than of the document.
     */
    fun setRate(rate: Float) {
        onPlayer { setPlaybackSpeed(if (rate > 0f) rate else 1f) }
    }

    /**
     * Where the mix is, and when that was true.
     *
     * `monotonicNs` is sampled beside the position on purpose. A drift monitor
     * that compares two positions read at unknown times is measuring its own
     * scheduling jitter as much as anything else.
     */
    fun state(): String {
        val out = JSONObject().put("epoch", epoch).put("released", released)
        if (released) return out.put("ok", false).toString()
        val read = {
            out.put("ok", true)
                .put("positionUs", player.currentPosition * 1000)
                .put("monotonicNs", System.nanoTime())
                .put("playing", player.isPlaying)
                .put("ready", player.playbackState == Player.STATE_READY)
                .put("ended", player.playbackState == Player.STATE_ENDED)
                .put("bufferedUs", player.bufferedPosition * 1000)
            lastError?.let { out.put("error", it) }
            Unit
        }
        if (Looper.myLooper() == Looper.getMainLooper()) {
            read()
        } else {
            // A state read from the JS thread has to hop and wait: reading
            // ExoPlayer off its own thread is undefined, and a stale cached
            // value is exactly what a drift monitor must not be given.
            val latch = java.util.concurrent.CountDownLatch(1)
            main.post {
                if (!released) runCatching { read() }
                latch.countDown()
            }
            if (!latch.await(50, java.util.concurrent.TimeUnit.MILLISECONDS)) {
                out.put("ok", false).put("error", "timed out reading player state")
            }
        }
        return out.toString()
    }

    fun release() {
        if (released) return
        PreviewTrace.mark("audio.release")
        released = true
        // On the player's own thread, explicitly. Nothing native is reachable
        // from a finalizer here, for the reason the video binding documents.
        if (Looper.myLooper() == Looper.getMainLooper()) player.release()
        else main.post { player.release() }
    }

    companion object {
        @Volatile private var instance: PreviewAudioPlayer? = null

        /** The one preview-audio player, created on demand. */
        /**
         * Players ever built, players released, and how many are alive now.
         *
         * A rebuild replaces the mix, and the question a bounds gate asks is
         * whether it also replaces the *player*. One alive at all times is the
         * design; the counters are what turn that from an argument about a
         * singleton into a measurement.
         */
        @Volatile var created = 0L
            private set

        @Volatile var releasedCount = 0L
            private set

        fun liveCount(): Int = if (instance?.released == false) 1 else 0

        fun instanceCounters(): org.json.JSONObject =
            org.json.JSONObject()
                .put("created", created)
                .put("released", releasedCount)
                .put("live", liveCount())

        fun require(context: Context): PreviewAudioPlayer {
            instance?.let { if (!it.released) return it }
            val built = build(context)
            created += 1
            instance = built
            return built
        }

        fun current(): PreviewAudioPlayer? = instance?.takeIf { !it.released }

        fun releaseAll() {
            if (instance?.released == false) releasedCount += 1
            instance?.release()
            instance = null
        }

        private fun build(context: Context): PreviewAudioPlayer {
            val latch = java.util.concurrent.CountDownLatch(1)
            var built: PreviewAudioPlayer? = null
            val make = {
                val exo = ExoPlayer.Builder(context).build()
                val wrapper = PreviewAudioPlayer(exo)
                exo.addListener(
                    object : Player.Listener {
                        override fun onPlayerError(error: PlaybackException) {
                            // Recorded rather than thrown: a mix that will not
                            // open is a state the coordinator has to see, not an
                            // exception on somebody else's thread.
                            wrapper.lastError = error.errorCodeName + ": " + error.message
                        }
                    },
                )
                built = wrapper
                // Publishing starts with the player and stops with it: an
                // anchor from a released player is a position that no longer
                // exists.
                wrapper.main.post(wrapper.anchorPump)
                latch.countDown()
            }
            if (Looper.myLooper() == Looper.getMainLooper()) make()
            else {
                Handler(Looper.getMainLooper()).post(make)
                latch.await(2, java.util.concurrent.TimeUnit.SECONDS)
            }
            return built ?: throw IllegalStateException("preview audio player could not be created")
        }
    }
}
