package dev.pictor.video

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test

/**
 * What must be true of availability callbacks around a source change.
 *
 * The listener runs on its own thread, so it can land at any moment relative to
 * a seek or a release. These pin the two outcomes that matter: a callback from
 * before a generation change must not stamp a frame after it, and one arriving
 * after teardown must not resurrect anything.
 */
class FrameLifecycleTest {

    private var now = 5_000_000_000L

    @Before
    fun clean() {
        FrameClock.reset()
        PlaybackAnchor.reset()
        now = 5_000_000_000L
        PlaybackAnchor.clock = { now }
        PlaybackAnchor.publish(PlaybackAnchor.Sample(0, now, 1f, true, false, false, 0))
    }

    @Test
    fun `availability recorded before a generation change cannot pair after it`() {
        FrameClock.offer(1_000, now)
        FrameClock.markAvailable()
        FrameClock.bump() // seek
        assertNull("the old frame belongs to a clip that is gone", FrameClock.take(now))
    }

    @Test
    fun `a late callback after a bump does not pair with new metadata`() {
        FrameClock.bump()
        FrameClock.offer(500, now) // new generation metadata
        // A stray availability from the old generation arrives now. It carries
        // no generation of its own, so it can only pair with what is queued —
        // and what is queued is current.
        FrameClock.markAvailable()
        val sample = FrameClock.take(now)!!
        assertEquals(500L, sample[FrameClock.Field.PTS_US])
        assertEquals(FrameClock.generation.toLong(), sample[FrameClock.Field.GENERATION])
    }

    @Test
    fun `nothing pairs after release`() {
        FrameClock.offer(1_000, now)
        FrameClock.markAvailable()
        FrameClock.bump() // release bumps
        FrameClock.markAvailable() // a callback that lost the race
        assertNull(FrameClock.take(now))
        assertNull(FrameClock.latestSample())
    }

    @Test
    fun `a callback storm with nothing to claim leaves the next frame intact`() {
        repeat(FrameClock.CAPACITY * 4) { FrameClock.markAvailable() }
        // Every one of those found no metadata, so each is an orphan and none
        // of them can consume the frame that arrives next.
        assertEquals((FrameClock.CAPACITY * 4).toLong(), FrameClock.counters()[6])
        FrameClock.offer(9_000, now)
        FrameClock.markAvailable()
        val sample = FrameClock.take(now)!!
        assertEquals(9_000L, sample[FrameClock.Field.PTS_US])
    }

    @Test
    fun `source replacement leaves no pairable state behind`() {
        FrameClock.offer(1_000, now); FrameClock.markAvailable()
        FrameClock.take(now)
        FrameClock.bump() // release
        FrameClock.bump() // new source
        assertNull(FrameClock.take(now))
        assertEquals(0, FrameClock.depth())
        assertEquals(0, FrameClock.pendingFrames())
    }

    @Test
    fun `generation on every emitted sample is the current one`() {
        repeat(3) {
            FrameClock.bump()
            FrameClock.offer(it.toLong(), now)
            FrameClock.markAvailable()
            val sample = FrameClock.take(now)!!
            assertEquals(FrameClock.generation.toLong(), sample[FrameClock.Field.GENERATION])
        }
    }
}
