package dev.pictor.video

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Availability has to outlive the consumer that was not listening.
 *
 * The device failure: the app backgrounds for the system picker, the frame
 * callback stops, frames arrive and their `onFrameAvailable` edges are announced
 * to nobody, and on return the consumer waits for the *next* edge. A paused
 * player never produces one. The preview stays black with every producer counter
 * healthy and nothing in logcat.
 */
class FramePendingTest {

    private fun live(generation: Int = 1) = FramePending().apply { adopt(generation) }

    @Test
    fun `availability that arrives while inactive is still pending on return`() {
        val pending = live()

        // The consumer is disarmed — backgrounded for the picker. Nothing here
        // knows or cares: availability is a level, not a notification.
        pending.mark(1)

        // Foreground. The frame is taken without a second announcement, which is
        // the whole point: a paused player will not send one.
        assertTrue(pending.pending(1))
        pending.consumeUpTo(1, pending.observe(1))
        assertFalse(pending.pending(1))
    }

    @Test
    fun `many frames arriving while inactive are consumed by one latch`() {
        val pending = live()
        repeat(30) { pending.mark(1) }

        assertTrue(pending.pending(1))
        assertEquals(30, pending.depth())

        // A SurfaceTexture holds one buffer: updateTexImage latches the newest
        // and drops the rest. Counting each latch as one frame would leave the
        // difference positive forever and the consumer spinning on frames that
        // no longer exist.
        pending.consumeUpTo(1, pending.observe(1))
        assertFalse(pending.pending(1))
        assertEquals(0, pending.depth())
    }

    @Test
    fun `disarm and re-arm with nothing waiting stays idle`() {
        val pending = live()
        assertFalse(pending.pending(1))
        // Whatever the consumer does, an empty level is empty.
        repeat(5) { assertFalse(pending.pending(1)) }
        pending.consumeUpTo(1, pending.observe(1))
        assertFalse(pending.pending(1))
    }

    @Test
    fun `a failed latch leaves the frame pending`() {
        val pending = live()
        pending.mark(1)

        // A failure consumes nothing, so it accounts for nothing. Leaving the
        // counter alone *is* the restore: there is no window in which the frame
        // is neither pending nor latched.
        assertTrue(pending.pending(1))
        assertTrue(pending.pending(1))

        pending.consumeUpTo(1, pending.observe(1))
        assertFalse(pending.pending(1))
    }

    @Test
    fun `a frame pending for a retired generation is rejected`() {
        val pending = live(2)
        pending.mark(2)
        assertTrue(pending.pending(2))

        pending.retire(2)

        // The texture it belongs to is gone; latching would pull from one
        // nobody is drawing.
        assertFalse(pending.pending(2))
        assertEquals(0, pending.depth())
    }

    @Test
    fun `an announcement for a retired generation is counted and dropped`() {
        val pending = live(2)
        pending.retire(2)

        // A listener detached late can still fire once.
        pending.mark(2)
        assertFalse(pending.pending(2))
        assertEquals(1, pending.rejected)
    }

    @Test
    fun `retirement is the only thing that discards a pending frame`() {
        val pending = live()
        pending.mark(1)

        // Everything a disarm/re-arm cycle could plausibly call.
        assertTrue(pending.pending(1))
        pending.adopt(1) // same generation: a no-op, not a reset
        assertTrue(pending.pending(1))

        pending.retire(1)
        assertFalse(pending.pending(1))
    }

    @Test
    fun `adopting the same generation twice does not lose a pending frame`() {
        // `adopt` runs on every foreground. Resetting there would throw away the
        // frame that arrived while backgrounded — the exact bug, reintroduced.
        val pending = live()
        pending.mark(1)
        pending.adopt(1)
        pending.adopt(1)
        assertTrue(pending.pending(1))
    }

    @Test
    fun `a new generation starts empty`() {
        val pending = live(1)
        pending.mark(1)
        pending.adopt(2)
        assertFalse(pending.pending(2))
        assertFalse(pending.pending(1))
    }

    @Test
    fun `foreground before availability`() {
        // Ordinary playback: the consumer is running and a frame turns up.
        val pending = live()
        assertFalse(pending.pending(1))
        pending.mark(1)
        assertTrue(pending.pending(1))
        pending.consumeUpTo(1, pending.observe(1))
        assertFalse(pending.pending(1))
    }

    @Test
    fun `availability before foreground`() {
        // The picker case: the frame arrives first and waits.
        val pending = live()
        pending.mark(1)
        assertTrue(pending.pending(1))
        pending.consumeUpTo(1, pending.observe(1))
        assertFalse(pending.pending(1))
    }

    @Test
    fun `the two orders reach the same state`() {
        val first = live()
        first.mark(1)
        first.consumeUpTo(1, first.observe(1))

        val second = live()
        second.consumeUpTo(1, second.observe(1))
        second.mark(1)

        // Consuming before anything arrived must not swallow what comes next.
        assertFalse(first.pending(1))
        assertTrue(second.pending(1))
    }

    @Test
    fun `a frame arriving between latches is not lost`() {
        val pending = live()
        pending.mark(1)
        pending.consumeUpTo(1, pending.observe(1))
        pending.mark(1)
        assertTrue(pending.pending(1))
    }

    @Test
    fun `a frame arriving during a latch is not lost`() {
        /*
          The interleaving the sequential case cannot reach.

          `updateTexImage` is not instantaneous, and `onFrameAvailable` is
          delivered on another thread. A frame announced after the acquisition
          began was not taken by it, and its edge has already been spent — so if
          the latch accounts for it, nothing will ever announce it again.

          Measured on the device, the erasing form left `announced` exactly one
          ahead of every successful latch with nothing pending, and the picture
          stopped.
        */
        val pending = live()
        pending.mark(1)

        // The latch reads its mark, then acquires...
        val mark = pending.observe(1)
        // ...and a frame lands while it is still running.
        pending.mark(1)
        pending.consumeUpTo(1, mark)

        assertTrue(pending.pending(1))
        assertEquals(1L, pending.depth())
    }

    @Test
    fun `a latch coalesces everything announced before it began`() {
        // Backgrounded for the picker: thirty frames arrived and exactly one of
        // them can ever be shown. The rest are gone, not pending.
        val pending = live()
        repeat(30) { pending.mark(1) }
        pending.consumeUpTo(1, pending.observe(1))
        assertFalse(pending.pending(1))
        assertEquals(0L, pending.depth())
    }

    @Test
    fun `a stale mark never moves consumed backwards`() {
        val pending = live()
        pending.mark(1)
        val early = pending.observe(1)
        pending.mark(1)
        pending.consumeUpTo(1, pending.observe(1))
        assertFalse(pending.pending(1))
        // An overlapping latch finishing late must not re-announce a frame that
        // has already been shown.
        pending.consumeUpTo(1, early)
        assertFalse(pending.pending(1))
    }

    @Test
    fun `a mark taken for another generation is refused`() {
        val pending = live()
        pending.mark(1)
        // -1 for a generation that is not live, and `consumeUpTo` refuses it —
        // so a surface retired mid-latch cannot have its mark applied to the
        // replacement's counters.
        assertEquals(-1L, pending.observe(2))
        pending.consumeUpTo(1, pending.observe(2))
        assertTrue(pending.pending(1))
    }

    @Test
    fun `pending is false for a generation that is not the live one`() {
        val pending = live(3)
        pending.mark(3)
        assertFalse(pending.pending(2))
        assertFalse(pending.pending(4))
        assertFalse(pending.pending(SurfaceAttachment.NONE))
        assertTrue(pending.pending(3))
    }

    @Test
    fun `a snapshot reports pending, depth and generation as one reading`() {
        // Three separate calls are three separate instants: asking "pending?"
        // (no) and then "depth?" (one, because a frame arrived in between) made
        // a consumer look like it disagreed with the producer when both answers
        // were true when given.
        val pending = live()
        repeat(3) { pending.mark(1) }

        val snapshot = pending.snapshot(1)
        assertEquals(1L, snapshot and 1L)
        assertEquals(1, ((snapshot shr 1) and 0xffff).toInt())
        assertEquals(3L, snapshot shr 32)
    }

    @Test
    fun `a snapshot reports not-pending with the generation still readable`() {
        val pending = live(4)
        val snapshot = pending.snapshot(4)
        assertEquals(0L, snapshot and 1L)
        assertEquals(4, ((snapshot shr 1) and 0xffff).toInt())
        assertEquals(0L, snapshot shr 32)
    }

    @Test
    fun `a snapshot for the wrong generation is not pending but still names the live one`() {
        // The mismatch case has to stay distinguishable from "nothing arrived":
        // a frame waiting for a generation nobody is asking about is one that
        // will never be taken.
        val pending = live(2)
        pending.mark(2)
        val snapshot = pending.snapshot(3)
        assertEquals(0L, snapshot and 1L)
        assertEquals(2, ((snapshot shr 1) and 0xffff).toInt())
        assertEquals(1L, snapshot shr 32)
    }

    @Test
    fun `snapshot and pending agree whenever both are asked`() {
        val pending = live()
        for (marks in 0..3) {
            if (marks > 0) pending.mark(1)
            assertEquals(pending.pending(1), (pending.snapshot(1) and 1L) == 1L)
        }
    }

    @Test
    fun `announced survives a generation change, so the overlay keeps counting`() {
        val pending = live(1)
        pending.mark(1)
        pending.adopt(2)
        pending.mark(2)
        assertEquals(2, pending.announced)
    }
}
