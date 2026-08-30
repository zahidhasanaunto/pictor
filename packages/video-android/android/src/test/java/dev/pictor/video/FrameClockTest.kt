package dev.pictor.video

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test

/**
 * The pairing rules, which decide what position a frame is reported at.
 *
 * Getting these wrong does not crash: it publishes a plausible number from the
 * wrong clip, which is the failure mode this whole mechanism exists to avoid.
 */
class FrameClockTest {

    @Before
    fun clean() {
        FrameClock.reset()
        PlaybackAnchor.reset()
    }

    private fun pts(sample: LongArray?) = sample?.get(1)

    @Test
    fun `one frame takes exactly one sample, in order`() {
        FrameClock.offer(1_000, 0)
        FrameClock.offer(2_000, 0)
        assertEquals(1_000L, pts(FrameClock.take()))
        assertEquals(2_000L, pts(FrameClock.take()))
        assertNull("a third frame has nothing to pair with", FrameClock.take())
    }

    @Test
    fun `a frame with no metadata is refused rather than guessed`() {
        assertNull(FrameClock.take())
        assertEquals(1L, FrameClock.counters()[1]) // unpaired
    }

    @Test
    fun `extra metadata simply waits for its frame`() {
        repeat(5) { FrameClock.offer(it.toLong(), 0) }
        assertEquals(5, FrameClock.depth())
        assertEquals(0L, pts(FrameClock.take()))
        assertEquals(4, FrameClock.depth())
    }

    @Test
    fun `a seek drops everything queued, so no frame takes an old timestamp`() {
        FrameClock.offer(1_000, 0)
        FrameClock.offer(2_000, 0)
        FrameClock.bump()
        assertNull("nothing of the new generation has arrived yet", FrameClock.take())
        FrameClock.offer(50, 0)
        assertEquals(50L, pts(FrameClock.take()))
    }

    @Test
    fun `stale entries are counted, not silently dropped`() {
        FrameClock.offer(1_000, 0)
        FrameClock.offer(2_000, 0)
        FrameClock.bump()
        assertEquals(2L, FrameClock.counters()[2]) // stale
    }

    @Test
    fun `a source replacement behaves like a seek`() {
        FrameClock.offer(9_000, 0)
        val before = FrameClock.generation
        FrameClock.bump() // release
        FrameClock.bump() // new source
        assertEquals(before + 2, FrameClock.generation)
        assertNull(FrameClock.take())
    }

    @Test
    fun `samples carry the generation that produced them`() {
        FrameClock.offer(1_000, 0)
        val sample = FrameClock.take()!!
        assertEquals(FrameClock.generation.toLong(), sample[0])
    }

    @Test
    fun `overflow drops the oldest and says so`() {
        repeat(FrameClock.CAPACITY + 5) { FrameClock.offer(it.toLong(), 0) }
        assertEquals(FrameClock.CAPACITY, FrameClock.depth())
        assertEquals(5L, FrameClock.counters()[0]) // overflowed
        // The oldest five are the ones gone, so the next frame gets the sixth.
        assertEquals(5L, pts(FrameClock.take()))
    }

    @Test
    fun `the high-water mark records the deepest the queue ever got`() {
        repeat(10) { FrameClock.offer(it.toLong(), 0) }
        repeat(10) { FrameClock.take() }
        assertEquals(10L, FrameClock.counters()[3])
    }

    @Test
    fun `release leaves nothing pairable behind`() {
        FrameClock.offer(1_000, 0)
        FrameClock.bump() // release bumps too
        assertEquals(0, FrameClock.depth())
        assertNull(FrameClock.take())
    }

    @Test
    fun `end of stream just stops offering, and the queue drains`() {
        FrameClock.offer(1_000, 0)
        assertEquals(1_000L, pts(FrameClock.take()))
        assertNull("no more frames, no more samples", FrameClock.take())
    }

    @Test
    fun `a sample has the documented shape`() {
        FrameClock.offer(1_234, 5_678)
        val sample = FrameClock.take()!!
        assertEquals(FrameClock.FIELDS, sample.size)
        assertEquals(1_234L, sample[1]) // pts
        assertEquals(5_678L, sample[3]) // scheduled release
    }

    @Test
    fun `the position rides the anchor, not a cross-thread read`() {
        PlaybackAnchor.publish(
            PlaybackAnchor.Sample(
                positionUs = 10_000_000,
                monotonicNs = System.nanoTime(),
                rate = 1f,
                playing = true,
                buffering = false,
                discontinuity = false,
                generation = 0,
            ),
        )
        FrameClock.offer(10_000_000, 0)
        val sample = FrameClock.take()!!
        // Extrapolated from the anchor, so within a few milliseconds of it.
        assertEquals(10_000_000.0, sample[2].toDouble(), 50_000.0)
    }

    @Test
    fun `a paused anchor does not extrapolate`() {
        val now = System.nanoTime()
        PlaybackAnchor.publish(
            PlaybackAnchor.Sample(7_000_000, now, 1f, false, false, false, 0),
        )
        assertEquals(7_000_000L, PlaybackAnchor.positionAt(now + 1_000_000_000L))
    }

    @Test
    fun `rate scales extrapolation`() {
        val now = System.nanoTime()
        PlaybackAnchor.publish(PlaybackAnchor.Sample(0, now, 2f, true, false, false, 0))
        // One second of wall clock at 2x is two seconds of media.
        assertEquals(2_000_000L, PlaybackAnchor.positionAt(now + 1_000_000_000L))
    }

    @Test
    fun `counters survive a reset only by being cleared`() {
        FrameClock.offer(1, 0)
        FrameClock.take()
        FrameClock.take()
        FrameClock.reset()
        assertArrayEquals(longArrayOf(0, 0, 0, 0, 0), FrameClock.counters())
    }
}
