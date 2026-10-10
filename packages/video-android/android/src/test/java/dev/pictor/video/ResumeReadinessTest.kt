package dev.pictor.video

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Resuming after the app has been in the background.
 *
 * The case these pin down is the one that wedged playback on a Pixel 7: the
 * transport clock a frame or two ahead of the newest frame, nothing able to
 * produce the frame the gate is waiting for, and a three-second timeout that
 * repeated on every press of play.
 *
 * The numbers are the measured ones, not invented ones — see
 * `timxel/docs/qa/music-picker-playback-wedge-2026-10-02.md`.
 */
class ResumeReadinessTest {

    // Measured: the two wedged runs, and the gap each had between the epoch
    // target and the newest latched frame.
    private val wedgedTarget = 2_720_000L
    private val wedgedFrame = 2_666_666L // 53,334 us behind, past the tolerance
    private val otherWedgedTarget = 2_780_000L
    private val otherWedgedFrame = 2_733_333L // 46,667 us behind

    @Test
    fun `the measured wedge cannot be released on the frame that exists`() {
        assertFalse(ResumeReadiness.matches(wedgedFrame, wedgedTarget))
        assertFalse(ResumeReadiness.matches(otherWedgedFrame, otherWedgedTarget))
    }

    @Test
    fun `a wedged resume re-primes at the frame on screen`() {
        assertEquals(wedgedFrame, ResumeReadiness.primeTargetUs(wedgedTarget, wedgedFrame))
        assertEquals(
            otherWedgedFrame,
            ResumeReadiness.primeTargetUs(otherWedgedTarget, otherWedgedFrame),
        )
    }

    @Test
    fun `the re-primed target is one the gate accepts`() {
        val primed = ResumeReadiness.primeTargetUs(wedgedTarget, wedgedFrame)!!
        // Not a nudge chosen to clear the comparison: it is the frame's own
        // timestamp, so the frame produced for it lands exactly on target.
        assertTrue(ResumeReadiness.matches(primed, primed))
    }

    @Test
    fun `a seek that moves is not swallowed as redundant`() {
        // The re-prime only works because the position differs from the clock.
        val primed = ResumeReadiness.primeTargetUs(wedgedTarget, wedgedFrame)!!
        assertFalse(
            isRedundantCompositionSeek(
                positionMs = wedgedTarget / 1000,
                targetUs = primed,
                state = 3,
            ),
        )
    }

    // --- cases that must stay exactly as they were -------------------------

    @Test
    fun `a resume the gate can already satisfy is left alone`() {
        // The runs that recovered: 23,763 us behind, inside the tolerance.
        assertNull(ResumeReadiness.primeTargetUs(5_990_429L, 5_966_666L))
        // And the ordinary case, a frame exactly on target.
        assertNull(ResumeReadiness.primeTargetUs(2_720_000L, 2_720_000L))
    }

    @Test
    fun `position zero is untouched`() {
        // Paused at the start, which never wedged in any run.
        assertNull(ResumeReadiness.primeTargetUs(0L, 0L))
    }

    @Test
    fun `nothing latched means nothing to conclude`() {
        // After a seek `FrameClock.bump` clears the latest sample; the seek's own
        // frame is coming and the ordinary wait is correct.
        assertNull(ResumeReadiness.primeTargetUs(2_720_000L, null))
    }

    @Test
    fun `a stale frame is not treated as the current picture`() {
        // Further behind than the forward tolerance is a stalled pipeline, not a
        // renderer that stopped two frames early. Seeking back to meet it would
        // start playback somewhere nobody asked for, so it times out instead.
        assertNull(ResumeReadiness.primeTargetUs(10_000_000L, 1_000_000L))
        assertNull(ResumeReadiness.primeTargetUs(10_000_000L, 8_999_999L))
        // The boundary itself is still the current picture.
        assertEquals(9_000_000L, ResumeReadiness.primeTargetUs(10_000_000L, 9_000_000L))
    }

    @Test
    fun `a frame ahead of the clock is never sought backwards to`() {
        assertNull(ResumeReadiness.primeTargetUs(2_000_000L, 2_500_000L))
    }

    @Test
    fun `repeated background and foreground cycles each re-prime`() {
        // Every cycle leaves the clock a little ahead of the newest frame, and
        // every one of them has to resolve on its own. A wait that was already
        // impossible must not be inherited by the next press of play.
        var clock = 1_000_000L
        var frame = 1_000_000L
        repeat(20) {
            // A cycle: the renderer stops ~1.6 frames before the transport does.
            clock += 53_334L
            val primed = ResumeReadiness.primeTargetUs(clock, frame)
            assertEquals("cycle $it", frame, primed)
            // The re-prime produces a frame at the target, and playback runs on.
            frame = primed!!
            assertTrue("cycle $it", ResumeReadiness.matches(frame, primed))
            clock = frame + 500_000L
            frame = clock
        }
    }
}
