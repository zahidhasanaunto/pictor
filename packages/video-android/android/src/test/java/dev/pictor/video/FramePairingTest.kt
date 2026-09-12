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
        val second = now + 43_000_000
        FrameClock.offer(1_000_000, now + 10_000_000)
        FrameClock.offer(1_033_333, second)
        FrameClock.markAvailable()

        /*
          `updateTexImage` takes the newest queued buffer, and the texture
          reports that buffer's release time.

          The timestamp is in the release domain, not the media one: on a Pixel
          7 `SurfaceTexture.getTimestamp` returns a `System.nanoTime` value —
          about forty-eight hours of uptime — and this test used to hand in the
          presentation time instead, which agreed with nothing.
        */
        val sample = FrameClock.take(now, second)
        assertNotNull(sample)
        assertEquals(1_033_333L, sample!![FrameClock.Field.PTS_US])
        assertEquals(second / 1000, sample[FrameClock.Field.TEXTURE_PTS_US])
        assertEquals(0L, FrameClock.mismatched)
    }

    @Test
    fun `a texture holding another frame is reported, not smoothed`() {
        FrameClock.offer(1_000_000, now + 10_000_000)
        FrameClock.markAvailable()

        // The buffer acquired is a later one whose metadata was coalesced away,
        // and far enough from anything known that repairing refuses it.
        val sample = FrameClock.take(now, now + 900_000_000L)
        assertNotNull(sample)
        assertEquals(1L, FrameClock.mismatched)
        // The record carries both, so the disagreement survives into the trace
        // rather than being resolved in favour of one of them here.
        assertEquals(1_000_000L, sample!![FrameClock.Field.PTS_US])
        assertEquals((now + 900_000_000L) / 1000, sample[FrameClock.Field.TEXTURE_PTS_US])
    }

    @Test
    fun `an arrival during acquisition stays pending`() {
        val first = now + 10_000_000
        val second = now + 43_000_000
        FrameClock.offer(1_000_000, first)
        FrameClock.markAvailable()

        // A frame lands while the latch is running. It was not taken by it, and
        // the texture still reports the first buffer's release time.
        FrameClock.offer(1_033_333, second)

        assertNotNull(FrameClock.take(now, first))
        FrameClock.markAvailable()
        val next = FrameClock.take(now + 33_000_000, second)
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

    /*
      The startup burst, as measured on a Pixel 7.

      The renderer released frames 2 to 7 in a burst; availability fired while
      only frame 2's metadata existed and claimed it; the latch then took frame
      7's buffer. The pair went out as frame 7's pixels labelled with frame 2's
      presentation time, and every timestamp in the system agreed it was right.
      Only the marker in the pixels disagreed.
    */
    @Test
    fun `the latched buffer decides the pair, not the claimed one`() {
        val releaseOf = { frame: Long -> now + frame * 16_666_000L }
        FrameClock.offer(33_333, releaseOf(2))
        // Availability fires with only frame 2 known, and claims it.
        FrameClock.markAvailable()
        // The rest of the burst arrives before anyone latches.
        for (frame in 3L..7L) FrameClock.offer(frame * 16_666, releaseOf(frame))

        // `updateTexImage` takes the newest buffer: frame 7's.
        val sample = FrameClock.take(now, releaseOf(7))
        assertEquals("paired with the buffer actually latched", 7 * 16_666L, pts(sample))
        assertEquals("and said so", 1L, FrameClock.repaired)
        assertEquals("the skipped entries are gone", 0, FrameClock.depth())
    }

    @Test
    fun `a buffer matching the claimed pair is left alone`() {
        val release = now + 16_666_000L
        FrameClock.offer(33_333, release)
        FrameClock.markAvailable()
        val sample = FrameClock.take(now, release)
        assertEquals(33_333L, pts(sample))
        assertEquals("nothing to repair", 0L, FrameClock.repaired)
    }

    @Test
    fun `without a usable texture timestamp the claimed pair still wins`() {
        // The fallback has to be the old behaviour: a producer that reports no
        // timestamp must not lose its pairing altogether.
        FrameClock.offer(33_333, now)
        FrameClock.markAvailable()
        FrameClock.offer(66_666, now + 16_666_000L)
        assertEquals(33_333L, pts(FrameClock.take(now, 0L)))
        assertEquals(0L, FrameClock.repaired)
    }

    @Test
    fun `a timestamp matching nothing does not drag in an unrelated frame`() {
        // Beyond the tolerance the match is refused rather than taken as the
        // nearest: a wrong pair chosen confidently is worse than the claimed one.
        FrameClock.offer(33_333, now)
        FrameClock.markAvailable()
        FrameClock.offer(66_666, now + 16_666_000L)
        assertEquals(33_333L, pts(FrameClock.take(now, now + 5_000_000_000L)))
        assertEquals(0L, FrameClock.repaired)
    }

    @Test
    fun `repairing never moves the pairing backwards`() {
        // An older entry cannot be chosen: it describes a buffer already
        // skipped, and showing it would run the picture backwards.
        FrameClock.offer(33_333, now)
        FrameClock.offer(66_666, now + 16_666_000L)
        FrameClock.markAvailable()
        // The texture reports the older release time; the claimed pair is newer.
        val sample = FrameClock.take(now, now)
        assertEquals("the newer claimed pair stands", 66_666L, pts(sample))
        assertEquals(0L, FrameClock.repaired)
    }

    private fun associated(sample: LongArray?) = sample?.get(FrameClock.Field.ASSOCIATION)

    /*
      A fallback pairing is a guess, and has to travel as one.

      The claimed metadata with whatever buffer happened to be latched is
      exactly the shape that put frame 7's pixels under frame 2's timestamp.
      Keeping it is right — a producer without timestamps still needs a picture
      — but nothing may gate readiness or judge identity on it.
    */
    @Test
    fun `a missing texture timestamp yields an unverified pair`() {
        FrameClock.offer(33_333, now + 10_000_000)
        FrameClock.markAvailable()
        val sample = FrameClock.take(now, 0L)
        assertEquals("the picture still pairs", 33_333L, pts(sample))
        assertEquals("but not verifiably", 0L, associated(sample))
        assertEquals(1L, FrameClock.unassociated)
    }

    @Test
    fun `a timestamp matching nothing yields an unverified pair`() {
        FrameClock.offer(33_333, now + 10_000_000)
        FrameClock.markAvailable()
        val sample = FrameClock.take(now, now + 5_000_000_000L)
        assertEquals(33_333L, pts(sample))
        assertEquals(0L, associated(sample))
        assertEquals(1L, FrameClock.unassociated)
    }

    @Test
    fun `two candidates equally close yield an unverified pair`() {
        // Both inside the window and the same distance away: neither can be
        // claimed, and picking the nearer by a nanosecond is a coin toss.
        val middle = now + 20_000_000
        FrameClock.offer(33_333, middle - 5_000_000)
        FrameClock.markAvailable()
        FrameClock.offer(66_666, middle + 5_000_000)
        val sample = FrameClock.take(now, middle)
        assertEquals("unverified rather than guessed", 0L, associated(sample))
        assertEquals(1L, FrameClock.unassociated)
    }

    @Test
    fun `a clear match is verified`() {
        val release = now + 10_000_000
        FrameClock.offer(33_333, release)
        FrameClock.markAvailable()
        FrameClock.offer(66_666, release + 33_000_000)
        val sample = FrameClock.take(now, release)
        assertEquals(33_333L, pts(sample))
        assertEquals(1L, associated(sample))
        assertEquals(0L, FrameClock.unassociated)
    }

    @Test
    fun `a repaired pair is verified, because it was matched`() {
        val releaseOf = { frame: Long -> now + frame * 16_666_000L }
        FrameClock.offer(33_333, releaseOf(2))
        FrameClock.markAvailable()
        for (frame in 3L..7L) FrameClock.offer(frame * 16_666, releaseOf(frame))
        val sample = FrameClock.take(now, releaseOf(7))
        assertEquals(7 * 16_666L, pts(sample))
        assertEquals(1L, associated(sample))
        assertEquals(0L, FrameClock.unassociated)
    }
}
