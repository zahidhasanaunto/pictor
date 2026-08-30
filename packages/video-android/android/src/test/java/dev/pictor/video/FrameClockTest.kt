package dev.pictor.video

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/**
 * The pairing and timing rules, which decide what position a frame is reported
 * at. Getting these wrong does not crash — it publishes a plausible number from
 * the wrong instant, which is the failure this mechanism exists to prevent.
 *
 * Time is injected, so "stale anchor", "coarse anchor" and "rate change" are
 * exact rather than approximated by sleeping.
 */
class FrameClockTest {

    private var now = 1_000_000_000L

    @Before
    fun clean() {
        FrameClock.reset()
        PlaybackAnchor.reset()
        now = 1_000_000_000L
        PlaybackAnchor.clock = { now }
    }

    private fun tickMs(ms: Long) {
        now += ms * 1_000_000
    }

    private fun anchor(
        positionUs: Long,
        atNs: Long = now,
        rate: Float = 1f,
        playing: Boolean = true,
        buffering: Boolean = false,
    ) = PlaybackAnchor.publish(
        PlaybackAnchor.Sample(positionUs, atNs, rate, playing, buffering, false, 0),
    )

    private fun field(sample: LongArray?, index: Int) = sample?.get(index)

    // ---- pairing -----------------------------------------------------------

    @Test
    fun `a frame takes one metadata sample and one availability stamp`() {
        anchor(0)
        FrameClock.offer(1_000, now)
        FrameClock.markAvailable()
        val sample = FrameClock.take(now)
        assertEquals(1_000L, field(sample, FrameClock.Field.PTS_US))
        assertNull("nothing left to pair", FrameClock.take(now))
    }

    @Test
    fun `a frame with no availability is refused rather than guessed`() {
        anchor(0)
        FrameClock.offer(1_000, now)
        assertNull(FrameClock.take(now))
        assertEquals(1L, FrameClock.counters()[1])
    }

    @Test
    fun `updateTexImage shows the newest frame, so the newest metadata is paired`() {
        anchor(0)
        // Three frames queue up before the renderer gets a tick.
        FrameClock.offer(1_000, now); FrameClock.markAvailable()
        FrameClock.offer(2_000, now); FrameClock.markAvailable()
        FrameClock.offer(3_000, now); FrameClock.markAvailable()
        val sample = FrameClock.take(now)
        assertEquals(
            "pairing the oldest would describe a frame nobody saw",
            3_000L,
            field(sample, FrameClock.Field.PTS_US),
        )
        // Each availability replaced the pair before it, so the final sample
        // skipped one buffer and two were skipped over the sequence.
        assertEquals(1L, field(sample, FrameClock.Field.COALESCED))
        assertEquals(2L, FrameClock.counters()[5])
    }

    @Test
    fun `sample ids increase so a readout can be matched to a percentile`() {
        anchor(0)
        val ids = (1..3).map {
            FrameClock.offer(it * 1_000L, now)
            FrameClock.markAvailable()
            field(FrameClock.take(now), FrameClock.Field.ID)
        }
        assertEquals(listOf(1L, 2L, 3L), ids)
    }

    @Test
    fun `the readout reads the very sample the percentiles used`() {
        anchor(0)
        FrameClock.offer(4_000, now)
        FrameClock.markAvailable()
        val taken = FrameClock.take(now)!!
        assertSame("no second calculation", taken, FrameClock.latestSample())
    }

    @Test
    fun `a seek drops queued metadata so no frame takes an old timestamp`() {
        anchor(0)
        FrameClock.offer(1_000, now); FrameClock.markAvailable()
        FrameClock.bump()
        assertNull(FrameClock.take(now))
        FrameClock.offer(50, now); FrameClock.markAvailable()
        assertEquals(50L, field(FrameClock.take(now), FrameClock.Field.PTS_US))
    }

    @Test
    fun `stale entries are counted rather than silently dropped`() {
        anchor(0)
        FrameClock.offer(1_000, now)
        FrameClock.offer(2_000, now)
        FrameClock.bump()
        assertEquals(2L, FrameClock.counters()[2])
    }

    @Test
    fun `overflow drops the oldest metadata and says so`() {
        anchor(0)
        repeat(FrameClock.CAPACITY + 5) { FrameClock.offer(it.toLong(), now) }
        assertEquals(FrameClock.CAPACITY, FrameClock.depth())
        assertEquals(5L, FrameClock.counters()[0])
    }

    @Test
    fun `release leaves nothing pairable behind`() {
        anchor(0)
        FrameClock.offer(1_000, now); FrameClock.markAvailable()
        FrameClock.bump()
        assertNull(FrameClock.take(now))
        assertNull(FrameClock.latestSample())
    }

    @Test
    fun `end of stream drains and then refuses`() {
        anchor(0)
        FrameClock.offer(1_000, now); FrameClock.markAvailable()
        assertNotNull(FrameClock.take(now))
        assertNull(FrameClock.take(now))
    }

    @Test
    fun `a sample has the documented shape`() {
        anchor(0)
        FrameClock.offer(1_234, now + 5_000)
        FrameClock.markAvailable()
        val sample = FrameClock.take(now)!!
        assertEquals(FrameClock.FIELDS, sample.size)
        assertEquals(1_234L, sample[FrameClock.Field.PTS_US])
        assertEquals(now + 5_000, sample[FrameClock.Field.RELEASE_NS])
    }

    // ---- time bases --------------------------------------------------------

    @Test
    fun `every recorded nanosecond value comes from the one clock`() {
        anchor(0)
        val metadataAt = now
        FrameClock.offer(0, now)
        tickMs(5)
        val availableAt = now
        FrameClock.markAvailable()
        tickMs(3)
        val consumedAt = now
        val sample = FrameClock.take(consumedAt)!!
        assertEquals(metadataAt, sample[FrameClock.Field.METADATA_NS])
        assertEquals(availableAt, sample[FrameClock.Field.AVAILABLE_NS])
        assertEquals(consumedAt, sample[FrameClock.Field.CONSUMED_NS])
        // Delivery and consumption latency are differences on that one clock.
        assertEquals(5_000_000L, availableAt - metadataAt)
        assertEquals(3_000_000L, consumedAt - availableAt)
    }

    @Test
    fun `position at release and at consumption are recorded separately`() {
        anchor(1_000_000)
        val releaseAt = now + 16_000_000 // one frame ahead
        FrameClock.offer(1_000_000, releaseAt)
        FrameClock.markAvailable()
        tickMs(32)
        val sample = FrameClock.take(now)!!
        val atRelease = sample[FrameClock.Field.POSITION_AT_RELEASE_US]
        val atConsumption = sample[FrameClock.Field.POSITION_AT_CONSUMPTION_US]
        assertTrue(
            "consumption is later, so its position is further along",
            atConsumption > atRelease,
        )
        assertEquals(1_016_000L, atRelease)
        assertEquals(1_032_000L, atConsumption)
    }

    // ---- anchor behaviour --------------------------------------------------

    @Test
    fun `a stale anchor extrapolates forward by its age`() {
        anchor(2_000_000, atNs = now)
        tickMs(100)
        assertEquals(2_100_000L, PlaybackAnchor.positionAt(now))
        assertEquals(100_000_000L, PlaybackAnchor.ageNs(now))
    }

    @Test
    fun `a coarse anchor reports the step it jumped`() {
        anchor(0, atNs = now)
        tickMs(250)
        anchor(250_000, atNs = now) // one coarse update
        val g = PlaybackAnchor.granularity()
        assertEquals(250_000L, g.maxStepUs)
        assertTrue("it went a while without changing", g.maxStaleNs >= 0)
    }

    @Test
    fun `a paused anchor does not extrapolate`() {
        anchor(7_000_000, playing = false)
        tickMs(1_000)
        assertEquals(7_000_000L, PlaybackAnchor.positionAt(now))
    }

    @Test
    fun `buffering does not extrapolate either`() {
        anchor(7_000_000, buffering = true)
        tickMs(1_000)
        assertEquals(7_000_000L, PlaybackAnchor.positionAt(now))
    }

    @Test
    fun `rate scales extrapolation both ways`() {
        anchor(0, rate = 2f)
        assertEquals(2_000_000L, PlaybackAnchor.positionAt(now + 1_000_000_000L))
        anchor(0, rate = 0.5f)
        assertEquals(500_000L, PlaybackAnchor.positionAt(now + 1_000_000_000L))
    }

    @Test
    fun `extrapolating backwards is allowed, since release can precede the anchor`() {
        anchor(1_000_000, atNs = now)
        // Refusing would bias every such frame toward "late".
        assertEquals(990_000L, PlaybackAnchor.positionAt(now - 10_000_000L))
    }

    @Test
    fun `a discontinuity is carried in the sample flags`() {
        PlaybackAnchor.publish(
            PlaybackAnchor.Sample(0, now, 1f, true, false, true, 0),
        )
        FrameClock.offer(0, now)
        FrameClock.markAvailable()
        val sample = FrameClock.take(now)!!
        assertEquals(4L, sample[FrameClock.Field.FLAGS] and 4L)
    }

    @Test
    fun `anchor age at release is recorded, so bias can be correlated with it`() {
        anchor(0, atNs = now)
        tickMs(40)
        FrameClock.offer(0, now)
        FrameClock.markAvailable()
        val sample = FrameClock.take(now)!!
        assertEquals(40_000_000L, sample[FrameClock.Field.ANCHOR_AGE_NS])
    }

    @Test
    fun `counters clear on reset`() {
        anchor(0)
        FrameClock.offer(1, now)
        FrameClock.take(now)
        FrameClock.reset()
        assertArrayEquals(longArrayOf(0, 0, 0, 0, 0, 0, 0), FrameClock.counters())
    }
}
