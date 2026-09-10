package dev.pictor.video

import java.util.concurrent.atomic.AtomicLong

/**
 * Whether a frame is waiting to be latched, as a level rather than an edge.
 *
 * `onFrameAvailable` is an edge: it fires once, and whoever was not listening at
 * that instant never learns it happened. The consumer stops when the app
 * backgrounds for the system picker, so every frame that arrives in that window
 * is announced to nobody — and on return the consumer waits for the *next*
 * edge. A paused player produces no next edge, so the preview stays black
 * forever with no error anywhere and the producer's counters all healthy.
 *
 * Two monotonic counters instead. Availability is a level — `available >
 * consumed` — which is true whenever there is something to take, however long
 * ago it arrived and whoever was or was not listening at the time.
 *
 * ## Coalescing is the point, not a side effect
 *
 * A `SurfaceTexture` holds one buffer: `updateTexImage` latches the *newest*
 * frame and drops whatever it skipped. So a successful latch sets `consumed` to
 * whatever `available` had reached, which is the honest accounting — thirty
 * frames arrived while backgrounded and exactly one of them can ever be shown.
 * Incrementing `consumed` by one per latch would leave the difference positive
 * forever and the consumer spinning on frames that no longer exist.
 *
 * ## A latch accounts for what it saw, never for what arrived meanwhile
 *
 * `updateTexImage` takes the newest buffer *as of the call*, so a latch may
 * legitimately account for many announcements at once. It may not account for
 * one that arrived while it was running: that frame was not taken, and setting
 * `consumed` to the count as it stands afterwards would erase its only
 * announcement — the edge has already been delivered and no second one is
 * coming for the same buffer.
 *
 * So the mark is read *before* the acquisition and consumed *up to* that mark.
 * Measured on the device, the erasing form left `announced` one ahead of every
 * successful latch with nothing pending: a frame delivered, dropped, and no
 * longer recorded as either.
 *
 * ## A failed latch restores nothing, because it took nothing
 *
 * `consumed` only moves on success. `updateTexImage` returns quietly when the
 * GL context is not current, so a failure means the buffer is still there —
 * leaving the counter alone *is* the restore, and there is no window in which a
 * frame is neither pending nor latched.
 *
 * ## Generations
 *
 * Availability is tagged with the surface generation it arrived for. A frame
 * pending against a retired surface is not a frame: the texture it belongs to is
 * gone, and latching it would pull from a texture nobody is drawing. Retirement
 * is the **only** thing that discards a pending frame; disarming the consumer
 * must not, which is the whole reason this type exists.
 *
 * Free of Android types so the orderings are testable on the JVM without a
 * device, a codec or a surface.
 */
internal class FramePending {

    /** Frames announced, ever. Only increases within a generation. */
    private val available = AtomicLong(0)

    /** Frames accounted for by a successful latch. */
    private val consumed = AtomicLong(0)

    /** The generation the counts above belong to. */
    @Volatile
    var generation: Int = SurfaceAttachment.NONE
        private set

    /** Availability signals that arrived for a generation already retired. */
    @Volatile
    var rejected: Long = 0
        private set

    /** Total announcements, for the overlay. Survives generation changes. */
    @Volatile
    var announced: Long = 0
        private set

    /** Begin counting for a live surface. Discards anything the old one had. */
    fun adopt(generation: Int) {
        if (this.generation == generation) return
        this.generation = generation
        available.set(0)
        consumed.set(0)
    }

    /**
     * A frame arrived.
     *
     * Takes the generation it arrived for: a listener detached late can fire
     * after its surface is gone, and that frame belongs to a texture that no
     * longer exists.
     */
    fun mark(generation: Int) {
        if (generation != this.generation || generation == SurfaceAttachment.NONE) {
            rejected += 1
            return
        }
        announced += 1
        available.incrementAndGet()
    }

    /** Whether a frame is waiting for [generation] right now. */
    fun pending(generation: Int): Boolean =
        generation == this.generation &&
            generation != SurfaceAttachment.NONE &&
            available.get() > consumed.get()

    /**
     * Pending-ness, depth and generation as **one** reading.
     *
     * Three separate calls are three separate instants. A consumer that asked
     * "is anything pending" (no), then "how deep is it" (one, because a frame
     * arrived in between), concluded the two halves disagreed — when in fact
     * both answers were true when given. That is a sampling artefact, and
     * suppressing the counter would have hidden a check that has real work to
     * do.
     *
     * Packed rather than returned as an object so it crosses JNI as one value
     * and cannot be torn: depth in the high bits, generation in the middle, and
     * pending in the low bit.
     */
    fun snapshot(generation: Int): Long {
        val available = this.available.get()
        val consumed = this.consumed.get()
        val current = this.generation
        val matches = generation == current && generation != SurfaceAttachment.NONE
        val depth = (available - consumed).coerceAtLeast(0).coerceAtMost(0xffff)
        val pending = if (matches && available > consumed) 1L else 0L
        return (depth shl 32) or ((current.toLong() and 0xffff) shl 1) or pending
    }

    /**
     * The announcement count right now, for a latch that is about to begin.
     *
     * [SurfaceAttachment.NONE] generations and stale ones get -1, which
     * [consumeUpTo] refuses — so a mark taken against a surface that is retired
     * mid-latch cannot be applied to its replacement's counters.
     */
    fun observe(generation: Int): Long =
        if (generation != this.generation || generation == SurfaceAttachment.NONE) -1
        else available.get()

    /**
     * A latch succeeded: everything announced *as of [mark]* is accounted for.
     *
     * Coalesced to the newest the latch could have seen, deliberately — see the
     * note above. Never past [mark], which is what keeps a frame announced
     * during the acquisition pending for the next tick instead of vanishing.
     */
    fun consumeUpTo(generation: Int, mark: Long) {
        if (generation != this.generation || mark < 0) return
        while (true) {
            val current = consumed.get()
            // Monotonic: a late mark from an overlapping latch must not move
            // `consumed` backwards and re-announce frames already shown.
            if (current >= mark) return
            if (consumed.compareAndSet(current, mark)) return
        }
    }

    /**
     * The surface is gone.
     *
     * The only thing that may discard a pending frame, because it is the only
     * thing that makes one meaningless.
     */
    fun retire(generation: Int) {
        if (generation != this.generation) return
        this.generation = SurfaceAttachment.NONE
        available.set(0)
        consumed.set(0)
    }

    /** How many frames are outstanding. Diagnostics; usually 0 or 1. */
    fun depth(): Long = (available.get() - consumed.get()).coerceAtLeast(0)
}
