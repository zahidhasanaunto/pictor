package dev.pictor.video

import java.util.concurrent.atomic.AtomicLong
import org.json.JSONArray
import org.json.JSONObject

/**
 * Every codec mix preparation owns, from creation to the end of release.
 *
 * ## Why this exists
 *
 * The picture stops advancing after a mix is prepared, and the minimal failing
 * configuration is preparation alone — no second player, no position pump, no
 * coordinator. Preparation's distinguishing feature is codecs: four decoders
 * for the sources, an encoder for the mix, and another encode/decode pair
 * inside the priming calibration. If one of them outlives the job, the video
 * decoder is competing for a hardware resource that nothing is going to give
 * back.
 *
 * That is a hypothesis, and this is what turns it into an answer. A `release()`
 * that was called is not the same as a release that finished, and a `finally`
 * block that ran is not the same as one that ran without throwing — so both
 * ends of every codec's life are recorded, with the exception path if there
 * was one.
 *
 * ## What it deliberately does not cover
 *
 * The preview video decoder. That belongs to `Media3Player` and lives as long
 * as the screen does; counting it here would make "live after publication"
 * always true and the check worthless. Ownership is the point: these are the
 * codecs a *job* created and must give back before it publishes.
 */
internal object CodecLedger {

    private val nextId = AtomicLong(0)

    class Entry(
        val id: Long,
        val role: String,
        val job: String,
        val createdNs: Long,
    ) {
        @Volatile var configuredNs: Long = 0
        @Volatile var startedNs: Long = 0
        @Volatile var stoppedNs: Long = 0
        @Volatile var releaseCalledNs: Long = 0
        @Volatile var releasedNs: Long = 0
        @Volatile var failure: String? = null

        val live: Boolean get() = releasedNs == 0L

        fun json(nowNs: Long): JSONObject =
            JSONObject()
                .put("id", id)
                .put("role", role)
                .put("job", job)
                .put("ageMs", (nowNs - createdNs) / 1_000_000)
                .put("configuredMs", ms(createdNs, configuredNs))
                .put("startedMs", ms(createdNs, startedNs))
                .put("stoppedMs", ms(createdNs, stoppedNs))
                .put("releaseCalledMs", ms(createdNs, releaseCalledNs))
                .put("releasedMs", ms(createdNs, releasedNs))
                // The gap between asking and finishing. A release that blocks
                // is a different defect from one that was never called.
                .put("releaseTookMs", ms(releaseCalledNs, releasedNs))
                .put("live", live)
                .also { o -> failure?.let { o.put("failure", it) } }

        private fun ms(from: Long, to: Long): Long =
            if (from == 0L || to == 0L) -1 else (to - from) / 1_000_000
    }

    private val entries = java.util.Collections.synchronizedList(ArrayList<Entry>())

    @Volatile var peakLive = 0
        private set

    /** The job codecs are attributed to, set around a preparation. */
    @Volatile var currentJob: String = "none"

    fun open(role: String): Entry {
        val entry = Entry(nextId.incrementAndGet(), role, currentJob, System.nanoTime())
        entries.add(entry)
        val live = liveCount()
        if (live > peakLive) peakLive = live
        return entry
    }

    fun liveCount(): Int = entries.count { it.live }

    fun liveEntries(): List<Entry> = entries.filter { it.live }

    /**
     * Everything recorded, newest last.
     *
     * Bounded by trimming completed entries once there are plenty: a
     * preparation creates seven or eight, and keeping every one from a long
     * session would grow without limit for no extra evidence.
     */
    fun snapshot(): JSONObject {
        val nowNs = System.nanoTime()
        val out = JSONArray()
        synchronized(entries) {
            for (e in entries) out.put(e.json(nowNs))
        }
        return JSONObject()
            .put("ok", true)
            .put("live", liveCount())
            .put("peakLive", peakLive)
            .put("total", entries.size)
            .put("entries", out)
    }

    fun trimCompleted(keep: Int = 32) {
        synchronized(entries) {
            val done = entries.filter { !it.live }
            if (done.size <= keep) return
            entries.removeAll(done.take(done.size - keep).toSet())
        }
    }

    fun reset() {
        entries.clear()
        peakLive = 0
    }
}
