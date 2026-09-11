package dev.pictor.video

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test

/**
 * The metadata/availability boundary, which is where a 600 ms error hid.
 *
 * `onFrameAvailable` coalesces, so availability callbacks are fewer than frames.
 * Consuming the two streams independently left metadata behind on every
 * coalesced callback and the surplus never cleared — the reported PTS fell
 * further behind the longer playback ran, while the picture stayed correct.
 *
 * These pin the handoff instead of the arithmetic: pairing happens when
 * availability fires, it claims everything queued, and the renderer consumes
 * one complete pair.
 */
class FramePairingTest {

    private var now = 2_000_000_000L

    @Before
    fun clean() {
        FrameClock.reset()
        PlaybackAnchor.reset()
        now = 2_000_000_000L
        PlaybackAnchor.clock = { now }
        PlaybackAnchor.publish(PlaybackAnchor.Sample(0, now, 1f, true, false, false, 0))
    }

    private fun tickMs(ms: Long) { now += ms * 1_000_000 }
    private fun pts(sample: LongArray?) = sample?.get(FrameClock.Field.PTS_US)

    @Test
    fun `metadata ahead of availability pairs with the newest`() {
        FrameClock.offer(1_000, now)
        FrameClock.offer(2_000, now)
        FrameClock.offer(3_000, now)
        FrameClock.markAvailable() // one coalesced callback for three frames
        assertEquals(
            "the renderer will latch the newest buffer",
            3_000L,
            pts(FrameClock.take(now)),
        )
        assertEquals("nothing left behind", 0, FrameClock.depth())
    }

    @Test
    fun `metadata never accumulates across coalesced callbacks`() {
        // The defect: each callback left surplus metadata, and the lag grew.
        repeat(100) { frame ->
            FrameClock.offer(frame * 33_333L, now)
            FrameClock.offer(frame * 33_333L + 16_000, now)
            FrameClock.markAvailable()
            FrameClock.take(now)
        }
        assertEquals("no surplus after a hundred coalesced ticks", 0, FrameClock.depth())
    }

    @Test
    fun `the reported pts tracks the newest frame, not a growing lag`() {
        var last = 0L
        repeat(50) { frame ->
            FrameClock.offer(frame * 33_333L, now)
            FrameClock.offer(frame * 33_333L + 16_000, now)
            FrameClock.markAvailable()
            last = pts(FrameClock.take(now))!!
        }
        assertEquals("the newest of the last pair", 49 * 33_333L + 16_000, last)
    }

    @Test
    fun `availability ahead of metadata is counted, not mispaired`() {
        FrameClock.markAvailable()
        assertEquals(1L, FrameClock.counters()[6]) // orphaned
        assertNull(FrameClock.take(now))
        // The next real frame still pairs correctly.
        FrameClock.offer(5_000, now)
        FrameClock.markAvailable()
        assertEquals(5_000L, pts(FrameClock.take(now)))
    }

    @Test
    fun `several frames before one UI tick yield one pair, the newest`() {
        for (frame in 1..5) {
            FrameClock.offer(frame * 1_000L, now)
            FrameClock.markAvailable()
        }
        assertEquals(5_000L, pts(FrameClock.take(now)))
        assertNull("only one pair is pending at a time", FrameClock.take(now))
    }

    @Test
    fun `delayed handler delivery still pairs the frame it belongs to`() {
        FrameClock.offer(7_000, now)
        tickMs(120) // the availability callback was slow to be scheduled
        FrameClock.markAvailable()
        val sample = FrameClock.take(now)!!
        assertEquals(7_000L, sample[FrameClock.Field.PTS_US])
        // The stamp reflects when we were told, which is what delivery measures.
        assertEquals(now, sample[FrameClock.Field.AVAILABLE_NS])
    }

    @Test
    fun `a seek discards metadata, availability and any pending pair`() {
        FrameClock.offer(1_000, now)
        FrameClock.markAvailable() // now pending
        FrameClock.offer(2_000, now) // and more metadata queued
        FrameClock.bump()
        assertNull(FrameClock.take(now))
        assertEquals(0, FrameClock.depth())
        assertEquals(0, FrameClock.pendingFrames())
    }

    @Test
    fun `a pair whose generation moved before consumption is refused`() {
        FrameClock.offer(1_000, now)
        FrameClock.markAvailable()
        FrameClock.bump()
        assertNull("the clip it belongs to is gone", FrameClock.take(now))
    }

    @Test
    fun `end of stream holds the last frame and then refuses`() {
        FrameClock.offer(9_000, now)
        FrameClock.markAvailable()
        assertEquals(9_000L, pts(FrameClock.take(now)))
        // No further frames arrive; the renderer keeps showing the last one and
        // the clock refuses to invent another pairing for it.
        assertNull(FrameClock.take(now))
        assertNotNull("the readout still has the last real sample", FrameClock.latestSample())
    }

    @Test
    fun `release during a callback storm leaves nothing pairable`() {
        repeat(50) {
            FrameClock.offer(it.toLong(), now)
            FrameClock.markAvailable()
        }
        FrameClock.bump() // release
        repeat(20) { FrameClock.markAvailable() } // callbacks that lost the race
        assertNull(FrameClock.take(now))
        assertEquals(0, FrameClock.depth())
        assertEquals(0, FrameClock.pendingFrames())
    }

    @Test
    fun `coalescing is counted so a silent drop is visible`() {
        FrameClock.offer(1_000, now)
        FrameClock.offer(2_000, now)
        FrameClock.offer(3_000, now)
        FrameClock.markAvailable()
        assertEquals(2L, FrameClock.counters()[5])
    }

    @Test
    fun `a replaced pending pair counts as coalesced too`() {
        FrameClock.offer(1_000, now); FrameClock.markAvailable()
        FrameClock.offer(2_000, now); FrameClock.markAvailable()
        // The first pair was never consumed; it describes a skipped buffer.
        assertEquals(2_000L, pts(FrameClock.take(now)))
        assertEquals(1L, FrameClock.counters()[5])
    }

    /*
      Identity, checked against what the texture actually holds.

      `markAvailable` coalesces the metadata deque to its newest entry, so the
      pairing between "the sample we kept" and "the buffer `updateTexImage`
      took" is an assumption. `SurfaceTexture.getTimestamp()` is the acquired
      buffer's own presentation time and is the only thing that can test it —
      and a mislabelled frame and a late frame produce the same offset, so
      without this they cannot be told apart afterwards.
    */

    @Test
    fun `two queued frames pair with the newest, and the texture agrees`() {
        FrameClock.offer(1_000_000, now + 10_000_000)
        FrameClock.offer(1_033_333, now + 43_000_000)
        FrameClock.markAvailable()

        // `updateTexImage` takes the newest queued buffer, and the texture
        // reports that frame's own timestamp.
        val sample = FrameClock.take(now, 1_033_333_000L)
        assertNotNull(sample)
        assertEquals(1_033_333L, sample!![FrameClock.Field.PTS_US])
        assertEquals(1_033_333L, sample[FrameClock.Field.TEXTURE_PTS_US])
        assertEquals(0L, FrameClock.mismatched)
    }

    @Test
    fun `a texture holding another frame is reported, not smoothed`() {
        FrameClock.offer(1_000_000, now + 10_000_000)
        FrameClock.markAvailable()

        // The buffer acquired is a later one whose metadata was coalesced away.
        val sample = FrameClock.take(now, 1_100_000_000L)
        assertNotNull(sample)
        assertEquals(1L, FrameClock.mismatched)
        // The record carries both, so the disagreement survives into the trace
        // rather than being resolved in favour of one of them here.
        assertEquals(1_000_000L, sample!![FrameClock.Field.PTS_US])
        assertEquals(1_100_000L, sample[FrameClock.Field.TEXTURE_PTS_US])
    }

    @Test
    fun `an arrival during acquisition stays pending`() {
        FrameClock.offer(1_000_000, now + 10_000_000)
        FrameClock.markAvailable()

        // A frame lands while the latch is running. It was not taken by it.
        FrameClock.offer(1_033_333, now + 43_000_000)

        assertNotNull(FrameClock.take(now, 1_000_000_000L))
        FrameClock.markAvailable()
        val next = FrameClock.take(now + 33_000_000, 1_033_333_000L)
        assertNotNull(next)
        assertEquals(1_033_333L, next!![FrameClock.Field.PTS_US])
        assertEquals(0L, FrameClock.mismatched)
    }

    @Test
    fun `a generation change refuses the pairing rather than mislabelling it`() {
        FrameClock.offer(1_000_000, now + 10_000_000)
        FrameClock.markAvailable()
        // A seek: the frame in flight belongs to the position being left.
        FrameClock.bump()
        assertNull(FrameClock.take(now, 1_000_000_000L))
    }

    @Test
    fun `a texture with no timestamp is counted as unverified`() {
        FrameClock.offer(1_000_000, now + 10_000_000)
        FrameClock.markAvailable()
        val sample = FrameClock.take(now, 0L)
        assertNotNull(sample)
        // Unverified is not the same as matching, and reporting it as a match
        // would make the identity check look like it had run.
        assertEquals(1L, FrameClock.unverified)
        assertEquals(0L, FrameClock.mismatched)
        assertEquals(-1L, sample!![FrameClock.Field.TEXTURE_PTS_US])
    }
}
