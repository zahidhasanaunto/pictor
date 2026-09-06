package dev.pictor.video

import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicLong

/**
 * Completed work, counted where it happens.
 *
 * The sibling of [ExportHeartbeat], and deliberately not the same thing. A beat
 * says the pipeline is alive; these counters say how much of the export exists.
 * A long mux beats hundreds of times and completes one unit of work, so a bar
 * driven by beats would race, and a watchdog driven by these counters would kill
 * a healthy 0.1× shard.
 *
 * Owned by the same epoch as the heartbeat, for the same reason: the export
 * before this one may still have a shader program running on a thread Media3
 * has not finished with, and a frame it emits must not be credited to the job
 * that is running now. Ownership is taken in `ExportGate.beginJob` and given
 * back in `endJob`; anything arriving on an older epoch is dropped.
 *
 * Read across the bridge by polling rather than pushed, because the native run
 * is one call that resolves at the end. Counting here is unthrottled; the
 * throttle belongs on the JavaScript side, where the crossings are.
 */
internal object ExportProgress {
    /** The epoch these counters belong to, or -1 when no job owns them. */
    @Volatile private var activeEpoch: Long = -1L

    private val shardFrames = ConcurrentHashMap<Int, AtomicLong>()
    @Volatile private var currentShard: Int = -1
    private val audioSamples = AtomicLong(0)
    private val audioPlanned = AtomicLong(0)
    @Volatile private var muxed: Boolean = false

    fun begin(epoch: Long) {
        synchronized(this) {
            shardFrames.clear()
            currentShard = -1
            audioSamples.set(0)
            audioPlanned.set(0)
            muxed = false
            activeEpoch = epoch
        }
    }

    fun end() {
        synchronized(this) { activeEpoch = -1L }
    }

    private fun owned(atEpoch: Long): Boolean = atEpoch == activeEpoch

    /**
     * Which shard the frames arriving now belong to.
     *
     * Shards run one at a time, so the producer does not have to know its own
     * index — which is just as well, because a `GlShaderProgram` is constructed
     * by Media3 and told nothing about the timeline.
     */
    fun enterShard(index: Int, atEpoch: Long) {
        if (!owned(atEpoch)) return
        currentShard = index
    }

    fun frame(atEpoch: Long) {
        if (!owned(atEpoch)) return
        val shard = currentShard
        if (shard < 0) return
        shardFrames.getOrPut(shard) { AtomicLong(0) }.incrementAndGet()
    }

    /** Mixed samples handed to the encoder, and what they count up to. */
    fun audio(done: Long, planned: Long, atEpoch: Long) {
        if (!owned(atEpoch)) return
        audioPlanned.set(planned)
        // Monotonic here as well as in the reporter: the encoder's input offset
        // is already monotonic, but a retried mix would restart it.
        while (true) {
            val seen = audioSamples.get()
            if (done <= seen || audioSamples.compareAndSet(seen, done)) break
        }
    }

    fun muxed(atEpoch: Long) {
        if (!owned(atEpoch)) return
        muxed = true
    }

    /** `shards` is dense from 0, so a shard that has emitted nothing reads 0. */
    fun snapshotJson(beats: Long): String {
        val highest = shardFrames.keys.maxOrNull() ?: -1
        val shards = JSONArray()
        for (i in 0..highest) shards.put(shardFrames[i]?.get() ?: 0L)
        return JSONObject()
            .put("shards", shards)
            .put("audioSamples", audioSamples.get())
            .put("audioPlanned", audioPlanned.get())
            .put("muxed", muxed)
            .put("beats", beats)
            .toString()
    }
}
