package dev.pictor.video

import android.content.Context
import android.os.Handler
import android.os.Looper
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import androidx.media3.common.audio.SpeedProvider
import androidx.media3.common.util.Size
import androidx.media3.transformer.Composition
import androidx.media3.transformer.CompositionPlayer
import androidx.media3.transformer.EditedMediaItem
import androidx.media3.transformer.EditedMediaItemSequence
import androidx.media3.transformer.Effects
import org.json.JSONArray
import org.json.JSONObject

/**
 * One playback clock for the picture and the prepared mix.
 *
 * ## Why this exists
 *
 * The two-player preview cannot meet the 60 ms gate. Attribution said why, and
 * none of it is tuneable: the two transports are compared through anchors
 * polled at 50 ms, so a single observation carries up to ±56 ms of uncertainty
 * against a 60 ms tolerance; the correction loop runs at 500 ms and each
 * corrective seek costs 200-400 ms, so the loop's own latency exceeds what it
 * is holding; and at a seam the project clock divides the local position by a
 * speed the player has not applied for about 450 ms.
 *
 * ## The contract that makes this possible
 *
 * Verified against media3 1.9.4 as installed, not against a summary of it:
 *
 * - `Renderer.render(positionUs, ...)` takes **renderer time** — "a
 *   continuously increasing value across all input sample streams" — so a
 *   project-wide audio stream has a coherent axis to sit on.
 * - `DefaultMediaClock` allows exactly one renderer to provide the clock
 *   ("Multiple renderer media clocks enabled" is an error), and
 *   `setPlaybackParameters` asks that clock first and takes back whatever it
 *   accepts. So the clock owner really is authoritative, and a clip's speed
 *   cannot be expressed as a global `PlaybackParameters` without dragging the
 *   mix along with it.
 * - Therefore the per-clip speed has to live in the *source* mapping, not in
 *   the clock. `Effects.createExperimentalSpeedChangingEffect` returns exactly
 *   that pair — an audio processor and a video timestamp adjustment — and
 *   `CompositionPlayer` is documented to accept speed effects only from it.
 *
 * `CompositionPlayer` builds one `ExoPlayer` per sequence but hands them a
 * single `Clock`, one playback thread, and one `PlaybackAudioGraphWrapper` that
 * mixes every sequence into one sink. That is the difference from the current
 * design: not "two clocks compared often" but one clock, with the picture timed
 * against the audio that is actually being played.
 *
 * ## What this deliberately is not
 *
 * A spike, behind [Diagnostics]. It does not replace the preview, it does not
 * touch preparation or export, and it claims nothing about live PCM gain or
 * fades — those are a separate capability and the mix it plays is the same
 * prepared file the current preview uses.
 *
 * Every timing value comes from the shared compiler: the host passes
 * `playlistOf()`'s items verbatim and this maps them onto media items. There is
 * no second interpretation of the project here, which is the invariant that
 * made the relaxation in the first place tolerable.
 */
internal object CompositionSpike {

    /** A constant speed for one clip. The compiler decided it; this carries it. */
    private class ConstantSpeed(private val speed: Float) : SpeedProvider {
        override fun getSpeed(timeUs: Long): Float = speed

        /*
          No further changes: a clip's speed is constant across the clip.

          `C.TIME_UNSET` and not `Long.MIN_VALUE` — they differ by one and the
          difference is not cosmetic. `SpeedProviderUtil` walks the speed
          changes to compute the item's presentation duration, and
          `Long.MIN_VALUE` failed its `checkState` with a bare
          `IllegalStateException` naming nothing.
        */
        override fun getNextSpeedChangeTimeUs(timeUs: Long): Long =
            androidx.media3.common.C.TIME_UNSET
    }

    private val main = Handler(Looper.getMainLooper())

    @Volatile private var player: CompositionPlayer? = null
    @Volatile private var lastError: String? = null
    @Volatile private var startedAtNs = 0L
    @Volatile private var readyAtNs = 0L
    @Volatile private var seekStartedNs = 0L
    @Volatile private var seekReadyNs = 0L

    /**
     * One reading of both clocks, taken together on the player's own thread.
     *
     * `CompositionPlayer` must be accessed from a single application thread —
     * reading its position from the JS thread throws "Player is accessed on the
     * wrong thread" — so the pairing is made here and published as a snapshot.
     *
     * This is polling, and it is not the polling the old design failed on.
     * There, two independently-pumped anchors were subtracted, so the error was
     * the sum of two staleness windows and could reach ±56 ms. Here both values
     * are read in the same statement on the same thread, so the *pairing* is
     * exact; the interval only affects how fresh the answer is, and the frame's
     * own age is carried so a stale one can be excluded rather than averaged.
     */
    private class Pairing(
        val atNs: Long,
        val positionUs: Long,
        val playing: Boolean,
        val playbackState: Int,
        val durationUs: Long,
        val presentedUs: Long,
        val presentedAgeNs: Long,
        /** How long the read itself took, which bounds the pairing error. */
        val readSpanNs: Long,
    )

    @Volatile private var pairing: Pairing? = null

    private val pump = object : Runnable {
        override fun run() {
            val p = player ?: return
            val before = System.nanoTime()
            val position = p.currentPosition * 1000
            val playing = p.isPlaying
            val playbackState = p.playbackState
            val duration = p.duration * 1000
            val frame = FrameClock.latestSample()
            val after = System.nanoTime()
            pairing = Pairing(
                atNs = after,
                positionUs = position,
                playing = playing,
                playbackState = playbackState,
                durationUs = duration,
                presentedUs = frame?.get(FrameClock.Field.PTS_US) ?: -1,
                /*
                  Aged from the *scheduled release*, not from the metadata callback.

                  `offer` is recorded when Media3 says a frame is about to be
                  rendered; the frame is actually presented at the release time
                  it hands the surface, which was measured at about 40 ms later.
                  Ageing from the callback overstates it by that much, and the
                  overstatement lands directly on the offset as a constant bias.
                */
                presentedAgeNs =
                    if (frame == null) -1 else after - frame[FrameClock.Field.RELEASE_NS],
                readSpanNs = after - before,
            )
            // A frame's worth. Fine grained because it costs one main-thread
            // read of already-computed values, and because the gate has to
            // resolve a transient that lasts a second and a half.
            main.postDelayed(this, 16)
        }
    }

    /** Players built and released, so a teardown gate can bound them. */
    @Volatile var built = 0L
        private set

    @Volatile var releasedCount = 0L
        private set

    fun state(): String {
        val p = player
        val json = JSONObject()
            .put("ok", true)
            .put("attached", p != null)
            .put("built", built)
            .put("released", releasedCount)
            .put("error", lastError ?: JSONObject.NULL)
            // Readiness is reported apart from synchronisation on purpose: a
            // preparation pause is a latency figure, not an A/V error, and
            // averaging one into the other is how a slow start reads as drift.
            .put("startupMs", if (readyAtNs > startedAtNs) (readyAtNs - startedAtNs) / 1_000_000 else -1)
            .put("seekMs", if (seekReadyNs > seekStartedNs) (seekReadyNs - seekStartedNs) / 1_000_000 else -1)
        val snapshot = pairing
        if (p == null || snapshot == null) return json.toString()
        return json
            /*
              Both readings, taken here, in one call.

              The position is the composition's own clock — driven by the audio
              graph — and the presented frame is what the consumer actually
              latched. Sampled together against one `System.nanoTime()`, the only
              uncertainty left is the position's millisecond quantisation and the
              frame's own age, and the age is reported so a sample taken during a
              stall can be excluded rather than averaged in.
            */
            .put("atNs", snapshot.atNs)
            .put("positionUs", snapshot.positionUs)
            .put("playing", snapshot.playing)
            .put("playbackState", snapshot.playbackState)
            .put("durationUs", snapshot.durationUs)
            .put("presentedUs", if (snapshot.presentedUs < 0) JSONObject.NULL else snapshot.presentedUs)
            .put("presentedAgeNs", snapshot.presentedAgeNs)
            .put("readSpanNs", snapshot.readSpanNs)
            // How old this pairing is by the time it is read. Reported so a
            // verdict is never taken from a snapshot the pump failed to refresh.
            .put("pairingAgeNs", System.nanoTime() - snapshot.atNs)
            .toString()
    }

    /**
     * Build the composition and attach it to the surface the preview already owns.
     *
     * @param specJson `{items:[{uri,startUs,endUs,speed}], mixUri, width, height}`
     *   exactly as `playlistOf()` produced it.
     */
    fun start(context: Context, specJson: String): String {
        if (!Diagnostics.ENABLED) return Diagnostics.unavailable()
        return try {
            val spec = JSONObject(specJson)
            val itemsJson = spec.getJSONArray("items")
            val width = spec.getInt("width")
            val height = spec.getInt("height")
            val mixUri = spec.optString("mixUri", "")
            // Required, not optional. `CompositionPlayer` computes each
            // sequence's duration up front and an audio-only item cannot supply
            // one on its own, so a missing value fails with a bare
            // `IllegalStateException` carrying only `C.TIME_UNSET`.
            val mixDurationUs = spec.optLong("mixDurationUs", 0L)

            val clips = ArrayList<EditedMediaItem>(itemsJson.length())
            for (i in 0 until itemsJson.length()) {
                clips.add(clipItem(itemsJson.getJSONObject(i)))
            }
            if (clips.isEmpty()) {
                return JSONObject().put("ok", false).put("error", "no items").toString()
            }

            val sequences = ArrayList<EditedMediaItemSequence>(2)
            sequences.add(EditedMediaItemSequence.Builder(clips).build())
            if (mixUri.isNotEmpty()) {
                sequences.add(
                    EditedMediaItemSequence.Builder(
                        EditedMediaItem.Builder(MediaItem.fromUri(mixUri))
                            // Audio only. The mix already covers the whole
                            // project; a video track here would be a second
                            // picture nobody asked for.
                            .setRemoveVideo(true)
                            .setDurationUs(mixDurationUs)
                            .build(),
                    ).build(),
                )
            }
            val composition = Composition.Builder(sequences).build()

            val surface = VideoSurface.currentSurface()
                ?: return JSONObject().put("ok", false).put("error", "no surface").toString()

            val done = java.util.concurrent.CountDownLatch(1)
            main.post {
                runCatching {
                    releaseLocked()
                    lastError = null
                    startedAtNs = System.nanoTime()
                    readyAtNs = 0
                    val p = CompositionPlayer.Builder(context).build()
                    p.setVideoSurface(surface, Size(width, height))
                    // The same hook the two-player path uses, so the presented
                    // frame is measured by the machinery already trusted.
                    p.setVideoFrameMetadataListener { presentationTimeUs, releaseTimeNs, _, _ ->
                        FrameClock.offer(presentationTimeUs, releaseTimeNs)
                    }
                    p.addListener(object : Player.Listener {
                        override fun onPlaybackStateChanged(state: Int) {
                            if (state == Player.STATE_READY) {
                                if (readyAtNs == 0L) readyAtNs = System.nanoTime()
                                if (seekStartedNs > seekReadyNs) seekReadyNs = System.nanoTime()
                            }
                        }

                        override fun onPlayerError(error: androidx.media3.common.PlaybackException) {
                            lastError = "${error.errorCodeName}: ${error.message}"
                        }
                    })
                    p.setComposition(composition)
                    p.prepare()
                    player = p
                    built += 1
                    pairing = null
                    main.removeCallbacks(pump)
                    pump.run()
                }.onFailure {
                    // With the stack, because a spike's first failure is
                    // usually a contract it is holding wrongly and the class
                    // name alone names none of them.
                    lastError = it.javaClass.simpleName + ": " + it.message
                    android.util.Log.e("PictorSpike", "composition start failed", it)
                }
                done.countDown()
            }
            done.await(5, java.util.concurrent.TimeUnit.SECONDS)
            JSONObject().put("ok", lastError == null)
                .put("error", lastError ?: JSONObject.NULL)
                .put("sequences", sequences.size)
                .put("clips", clips.size)
                .toString()
        } catch (e: Exception) {
            JSONObject().put("ok", false).put("error", e.javaClass.simpleName + ": " + e.message)
                .toString()
        }
    }

    private fun clipItem(o: JSONObject): EditedMediaItem {
        val startUs = o.getLong("startUs")
        val endUs = o.getLong("endUs")
        val speed = o.getDouble("speed").toFloat()
        val media = MediaItem.Builder()
            .setUri(o.getString("uri"))
            .setClippingConfiguration(
                MediaItem.ClippingConfiguration.Builder()
                    .setStartPositionMs(startUs / 1000)
                    .setEndPositionMs(endUs / 1000)
                    .build(),
            )
            .build()
        val builder = EditedMediaItem.Builder(media)
            /*
              No clip audio, ever.

              The prepared mix already contains it — that is what makes it a
              mix — and letting the clip's own track through would play the
              whole timeline twice. This is the same rule the two-player path
              enforces by muting the source player.
            */
            .setRemoveAudio(true)
            .setDurationUs(endUs - startUs)
        if (speed != 1f) {
            /*
              Speed as a source mapping, not as a clock rate.

              `CompositionPlayer` accepts speed effects only from this factory,
              and the reason it has to is the clock contract: a global
              `PlaybackParameters` speed would scale the one axis every sequence
              shares, dragging the mix to 2x with the picture. The pair is an
              audio processor and a video timestamp adjustment, which is exactly
              "the clip's compiled source-time mapping" expressed where the
              player can honour it.
            */
            val pair = Effects.createExperimentalSpeedChangingEffect(ConstantSpeed(speed))
            builder.setEffects(Effects(listOf(pair.first), listOf(pair.second)))
        }
        return builder.build()
    }

    fun play(): String = onPlayer { it.play() }

    fun pause(): String = onPlayer { it.pause() }

    fun seek(positionUs: Long): String = onPlayer {
        seekStartedNs = System.nanoTime()
        seekReadyNs = 0
        it.seekTo(positionUs / 1000)
    }

    fun release(): String {
        val done = java.util.concurrent.CountDownLatch(1)
        main.post { releaseLocked(); done.countDown() }
        done.await(5, java.util.concurrent.TimeUnit.SECONDS)
        return JSONObject().put("ok", true).put("released", releasedCount).toString()
    }

    /** Main-thread only: `CompositionPlayer` requires one application thread. */
    private fun releaseLocked() {
        main.removeCallbacks(pump)
        pairing = null
        player?.let {
            runCatching { it.release() }
            releasedCount += 1
        }
        player = null
    }

    private fun onPlayer(block: (CompositionPlayer) -> Unit): String {
        if (!Diagnostics.ENABLED) return Diagnostics.unavailable()
        val p = player ?: return JSONObject().put("ok", false).put("error", "not started").toString()
        main.post { runCatching { block(p) }.onFailure { lastError = it.message } }
        return JSONObject().put("ok", true).toString()
    }
}
