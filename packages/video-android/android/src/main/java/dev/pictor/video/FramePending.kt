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
     * A latch succeeded: everything announced so far is now accounted for.
     *
     * Coalesced to the newest deliberately — see the note above.
     */
    fun consumeAll(generation: Int) {
        if (generation != this.generation) return
        consumed.set(available.get())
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
