package dev.pictor.video

import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * The orderings that made an export take ten minutes to report a failure it
 * already knew about.
 *
 * Every one of these reproduces on the previous implementation — a `Boolean`
 * that only ended on the latch or the deadline — which is the point of testing
 * the wait rather than the exporter.
 */
class BoundedWaitTest {

    /** A clock that only moves when a slice is waited out. */
    private class Fake(
        val settleAfterSlices: Int = Int.MAX_VALUE,
        val cancelAfterSlices: Int = Int.MAX_VALUE,
    ) {
        var nowMs = 0L
        var slices = 0
        val logged = mutableListOf<Long>()

        fun await(ms: Long): Boolean {
            slices += 1
            nowMs += ms
            return slices >= settleAfterSlices
        }

        fun cancelled(): Boolean = slices >= cancelAfterSlices
    }

    private fun run(f: Fake, timeoutMs: Long = 600_000, sliceMs: Long = 4_000) =
        BoundedWait.await(
            timeoutMs = timeoutMs,
            sliceMs = sliceMs,
            nowMs = { f.nowMs },
            awaitSlice = { f.await(it) },
            cancelled = { f.cancelled() },
            onSlice = { f.logged.add(it) },
        )

    @Test
    fun `a run that answers settles`() {
        val f = Fake(settleAfterSlices = 2)
        assertEquals(BoundedWait.Outcome.Settled, run(f))
    }

    @Test
    fun `a cancel ends the wait instead of running out the deadline`() {
        // The defect: 600 s of deadline, a cancel after one slice, and the old
        // wait sat for all 600 s because only the latch could end it.
        val f = Fake(cancelAfterSlices = 1)
        assertEquals(BoundedWait.Outcome.Cancelled, run(f))
        assertEquals(4_000L, f.nowMs)
    }

    @Test
    fun `a cancel that is already set costs no slice at all`() {
        val f = Fake(cancelAfterSlices = 0)
        assertEquals(BoundedWait.Outcome.Cancelled, run(f))
        assertEquals(0, f.slices)
    }

    @Test
    fun `settling outranks a cancel in the same slice`() {
        // A run that finished while the cancel was in flight has a real result,
        // and reporting it as cancelled would throw away a successful export.
        val f = Fake(settleAfterSlices = 1, cancelAfterSlices = 1)
        assertEquals(BoundedWait.Outcome.Settled, run(f))
    }

    @Test
    fun `an expired deadline is a timeout, not a cancellation`() {
        // The distinction the caller reports: only one of these means the
        // platform stopped answering.
        val f = Fake()
        assertEquals(BoundedWait.Outcome.TimedOut, run(f, timeoutMs = 12_000))
        assertEquals(12_000L, f.nowMs)
    }

    @Test
    fun `the last slice is trimmed to the deadline`() {
        // Without the trim the wait overshoots by up to a whole slice, which is
        // how a 600 s deadline became 600 010 ms.
        val f = Fake()
        assertEquals(BoundedWait.Outcome.TimedOut, run(f, timeoutMs = 5_000))
        assertEquals(5_000L, f.nowMs)
    }

    @Test
    fun `progress is reported once per completed slice`() {
        val f = Fake()
        run(f, timeoutMs = 12_000)
        assertEquals(listOf(4_000L, 8_000L, 12_000L), f.logged)
    }
}
