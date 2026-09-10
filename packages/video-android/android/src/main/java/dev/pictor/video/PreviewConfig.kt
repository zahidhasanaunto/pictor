package dev.pictor.video

import org.json.JSONObject

/**
 * Which parts of the music preview exist, for bisecting a failure.
 *
 * The picture stops advancing when music is active and the counters say the
 * *consumer* stopped: `available` reaches three and stays there while the
 * decoder keeps offering. Three availability callbacks and a stalled consumer
 * is what a full BufferQueue looks like — nothing latches, so nothing is
 * recycled, so the producer has nowhere to put frame four.
 *
 * That narrows it to the render path, and the music preview added four things
 * that could reach it: a second `ExoPlayer`, its position pump on the main
 * looper, the stall coordinator that ticks from the video player's own pump,
 * and the mix actually playing. Turning them off one at a time is the only way
 * to say which, and guessing between them is how the last three "fixes" in this
 * area were tuning rather than repair.
 *
 * Every flag defaults to on, so a build without diagnostics behaves exactly as
 * production does. They are settable only through the diagnostics-gated module
 * method, and the harness persists a choice so a *fresh process* can apply it —
 * an intermittent failure re-measured inside a warm process is not the same
 * experiment.
 */
internal object PreviewConfig {

    /** Create and load the second player at all. */
    @Volatile var loadPlayer = true

    /** Let the mix actually start when playback starts. */
    @Volatile var startMix = true

    /** Publish the mix's position anchor from the main looper. */
    @Volatile var positionPump = true

    /** Run the stall coordinator. */
    @Volatile var coordinator = true

    /**
     * Let the drift check act on what it finds.
     *
     * The controlled comparison for correction-seek interference. The trace
     * implicates it directly: at a seam the project clock runs at half rate for
     * ~450 ms while the player applies a speed change it has already reported,
     * a correction fires on that wrong reading, and the overshoot it leaves is
     * larger and longer-lived than the excursion it was answering. Turning the
     * correction off — while still measuring and recording what it *would* have
     * done — separates the excursion from the response to it.
     */
    @Volatile var driftCorrection = true

    /**
     * Keep a copy of the mixed PCM for the attribution gate.
     *
     * Off by default. A 33-second stereo mix is 12.7 MB and this held one for
     * the life of the process, in addition to the array being encoded — a cost
     * paid by every run after the one experiment that wanted it.
     */
    @Volatile var retainMixedPcm = false

    fun apply(json: String): JSONObject {
        if (!Diagnostics.ENABLED) return JSONObject(Diagnostics.unavailable())
        return try {
            val o = JSONObject(json)
            if (o.has("loadPlayer")) loadPlayer = o.getBoolean("loadPlayer")
            if (o.has("startMix")) startMix = o.getBoolean("startMix")
            if (o.has("positionPump")) positionPump = o.getBoolean("positionPump")
            if (o.has("coordinator")) coordinator = o.getBoolean("coordinator")
            if (o.has("driftCorrection")) driftCorrection = o.getBoolean("driftCorrection")
            if (o.has("retainMixedPcm")) retainMixedPcm = o.getBoolean("retainMixedPcm")
            current().put("ok", true)
        } catch (e: Exception) {
            JSONObject().put("ok", false).put("error", e.javaClass.simpleName)
        }
    }

    fun current(): JSONObject =
        JSONObject()
            .put("loadPlayer", loadPlayer)
            .put("startMix", startMix)
            .put("positionPump", positionPump)
            .put("coordinator", coordinator)
            .put("driftCorrection", driftCorrection)
            .put("retainMixedPcm", retainMixedPcm)

    fun reset() {
        loadPlayer = true
        startMix = true
        positionPump = true
        coordinator = true
        driftCorrection = true
        retainMixedPcm = false
    }
}
