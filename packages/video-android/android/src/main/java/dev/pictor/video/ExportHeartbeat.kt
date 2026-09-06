package dev.pictor.video

import java.util.concurrent.atomic.AtomicLong

/**
 * Evidence that an export is still working, as distinct from how far it has got.
 *
 * Progress is what a person sees, throttled to a few updates a second because
 * that is all anyone can read. A heartbeat is not throttled and does not have to
 * move the visible percentage: one muxed sample batch, one repeated cadence
 * copy, one block of copied bytes. Keeping the two apart is what stops a long
 * mux from looking stalled because its percentage barely moves, and a 0.1x shard
 * from looking stalled because it legitimately runs for minutes.
 *
 * ## Beats are owned
 *
 * A process-wide sink with no identity is a hazard: a decoder thread from a run
 * that has already been released can still be unwinding, and its beat would land
 * on whatever job happens to be current — keeping a genuinely stalled export
 * alive with the dying breaths of the previous one. That is the exact failure a
 * watchdog exists to catch, so beats carry the epoch of the work that produced
 * them and a beat from any other epoch is discarded.
 *
 * Producers capture the epoch once, when they start, and hand it back with every
 * beat. They never read the current epoch at beat time — that would defeat the
 * check by construction.
 *
 * ## No fabricated liveness
 *
 * Nothing here beats on a timer. A "still alive" tick from a scheduler would
 * keep the watchdog quiet precisely when a worker is blocked, which is the one
 * situation it is meant to report. Every beat is a piece of work that happened
 * or a blocking step that completed.
 */
internal object ExportHeartbeat {
    private val epoch = AtomicLong(0)

    @Volatile private var sink: ((String) -> Unit)? = null

    /**
     * Take ownership for a new job.
     *
     * Returns the epoch producers must carry. Bumped rather than reused so beats
     * already in flight from the previous job cannot be mistaken for this one's.
     */
    fun attach(to: (String) -> Unit): Long {
        val next = epoch.incrementAndGet()
        sink = to
        return next
    }

    /** Give it up. Beats afterwards are ignored until the next `attach`. */
    fun detach() {
        epoch.incrementAndGet()
        sink = null
    }

    /** The epoch a producer should capture when it starts. */
    fun currentEpoch(): Long = epoch.get()

    /**
     * Record a beat from `source`, on behalf of `atEpoch`.
     *
     * Ignored when nothing is exporting, and ignored when the epoch is not the
     * current one — a late beat from a released run proves nothing about the job
     * running now.
     */
    fun beat(source: String, atEpoch: Long) {
        if (atEpoch != epoch.get()) return
        sink?.invoke(source)
    }
}
