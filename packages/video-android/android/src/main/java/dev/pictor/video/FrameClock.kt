package dev.pictor.video

/**
 * One canonical sample per displayed frame — the only source of timing truth.
 *
 * Everything reported about synchronisation comes from here: the percentiles
 * and the on-screen readout read the *same* sample, matched by [Sample.ID]. An
 * independent readout calculation was how a 22 ms disagreement went unnoticed
 * between two views of one quantity.
 *
 * ## What is paired with what
 *
 * `VideoFrameMetadataListener` fires just before a frame is released to the
 * surface; `onFrameAvailable` follows once it is queued. Both are recorded, and
 * a frame consumed by the renderer takes one of each.
 *
 * **`updateTexImage()` jumps to the most recent frame**, discarding anything
 * queued behind it. So when several frames are pending the renderer is not
 * showing the oldest, and pairing it with the oldest metadata would describe a
 * frame nobody saw. [take] therefore drains to the newest and counts what it
 * skipped as [coalesced] — dropped by the buffer queue, not lost by us.
 *
 * ## Time bases
 *
 * Every nanosecond value here is `System.nanoTime`. `releaseTimeNs` from Media3
 * is documented on that clock, `onFrameAvailable` is stamped with it, and the
 * anchor is published with it, so differences between them are meaningful. The
 * only microsecond values are media times. `TIME_UNSET` never reaches this
 * class; the player maps it to zero before publishing.
 *
 * **Every method is `@JvmStatic`.** A Kotlin `object`'s members are instance
 * methods on `INSTANCE`, so `GetStaticMethodID` returns null without it and JNI
 * aborts the process with `JNI DETECTED ERROR IN APPLICATION: mid == null` — no
 * Java stack, and a message naming the JNI call rather than the annotation.
 */
internal object FrameClock {

    /** A few frames of pipeline depth, and no more. */
    const val CAPACITY = 32

    /** Fields of one canonical sample, in the order [take] returns them. */
    const val FIELDS = 16

    /** Indices into the returned array. Mirrored in `pictor_videosurface.cpp`. */
    object Field {
        const val ID = 0
        const val GENERATION = 1
        const val PTS_US = 2
        const val METADATA_NS = 3
        const val RELEASE_NS = 4
        const val AVAILABLE_NS = 5
        const val CONSUMED_NS = 6
        const val ANCHOR_POSITION_US = 7
        const val ANCHOR_NS = 8
        const val RATE_MILLI = 9
        const val POSITION_AT_RELEASE_US = 10
        const val POSITION_AT_CONSUMPTION_US = 11
        const val FLAGS = 12
        const val ANCHOR_AGE_NS = 13
        const val COALESCED = 14
        const val RESERVED = 15
    }

    private val lock = Any()
    private val metadata = ArrayDeque<LongArray>()
    private val available = ArrayDeque<Long>()

    @Volatile
    var generation: Int = 0
        private set

    @Volatile
    private var nextId: Long = 1

    /** The sample the renderer most recently consumed. Readout reads this. */
    @Volatile
    private var latest: LongArray? = null

    @Volatile var overflowed: Long = 0; private set
    @Volatile var unpaired: Long = 0; private set
    @Volatile var stale: Long = 0; private set
    @Volatile var coalesced: Long = 0; private set
    @Volatile var highWater: Int = 0; private set

    /** Everything queued belongs to the clip that has just been replaced. */
    @JvmStatic
    fun bump() {
        synchronized(lock) {
            generation += 1
            stale += metadata.size
            metadata.clear()
            available.clear()
            latest = null
        }
    }

    /** From `VideoFrameMetadataListener`, before the frame is released. */
    @JvmStatic
    fun offer(ptsUs: Long, scheduledReleaseNs: Long) {
        val now = PlaybackAnchor.nowNs()
        val anchor = PlaybackAnchor.latest()
        val sample = LongArray(FIELDS)
        sample[Field.GENERATION] = generation.toLong()
        sample[Field.PTS_US] = ptsUs
        sample[Field.METADATA_NS] = now
        sample[Field.RELEASE_NS] = scheduledReleaseNs
        sample[Field.ANCHOR_POSITION_US] = anchor.positionUs
        sample[Field.ANCHOR_NS] = anchor.monotonicNs
        sample[Field.RATE_MILLI] = (anchor.rate * 1000).toLong()
        sample[Field.POSITION_AT_RELEASE_US] = PlaybackAnchor.positionAt(scheduledReleaseNs)
        sample[Field.FLAGS] = stateBits(anchor)
        sample[Field.ANCHOR_AGE_NS] = PlaybackAnchor.ageNs(scheduledReleaseNs)
        synchronized(lock) {
            if (metadata.size >= CAPACITY) {
                metadata.removeFirst()
                overflowed += 1
            }
            metadata.addLast(sample)
            if (metadata.size > highWater) highWater = metadata.size
        }
    }

    /** From `SurfaceTexture.OnFrameAvailableListener`, once queued. */
    @JvmStatic
    fun markAvailable() {
        val now = PlaybackAnchor.nowNs()
        synchronized(lock) {
            if (available.size >= CAPACITY) available.removeFirst()
            available.addLast(now)
        }
    }

    @JvmStatic
    fun pendingFrames(): Int = synchronized(lock) { available.size }

    private fun stateBits(anchor: PlaybackAnchor.Sample): Long {
        var bits = 0L
        if (anchor.playing) bits = bits or 1L
        if (anchor.buffering) bits = bits or 2L
        if (anchor.discontinuity) bits = bits or 4L
        return bits
    }

    /**
     * Complete the sample for the frame the renderer is about to show.
     *
     * Drains to the newest pending frame, because that is the one
     * `updateTexImage` will produce. Returns null when nothing of the current
     * generation is pending — the honest answer after a seek, and better than
     * a stale pairing.
     */
    @JvmStatic
    fun take(consumedNs: Long): LongArray? {
        synchronized(lock) {
            if (available.isEmpty()) {
                unpaired += 1
                return null
            }
            var skipped = 0
            while (available.size > 1) {
                available.removeFirst()
                // Only ever drop metadata that has a successor. The two queues
                // are 1:1 in normal operation, but a burst of availability with
                // no matching metadata must not consume the entry the newest
                // frame needs — that turns a coalesce into an unpaired frame.
                if (metadata.size > 1) metadata.removeFirst()
                skipped += 1
            }
            coalesced += skipped.toLong()
            val availableNs = available.removeFirst()

            while (metadata.isNotEmpty() &&
                metadata.first()[Field.GENERATION] != generation.toLong()
            ) {
                metadata.removeFirst()
                stale += 1
            }
            if (metadata.isEmpty()) {
                unpaired += 1
                return null
            }
            val sample = metadata.removeFirst()
            sample[Field.ID] = nextId++
            sample[Field.AVAILABLE_NS] = availableNs
            sample[Field.CONSUMED_NS] = consumedNs
            sample[Field.POSITION_AT_CONSUMPTION_US] = PlaybackAnchor.positionAt(consumedNs)
            sample[Field.COALESCED] = skipped.toLong()
            latest = sample
            return sample
        }
    }

    /** The most recent canonical sample, for a readout. Never recomputed. */
    @JvmStatic
    fun latestSample(): LongArray? = latest

    @JvmStatic
    fun depth(): Int = synchronized(lock) { metadata.size }

    /** overflowed, unpaired, stale, highWater, generation, coalesced. */
    @JvmStatic
    fun counters(): LongArray = longArrayOf(
        overflowed, unpaired, stale, highWater.toLong(), generation.toLong(), coalesced,
    )

    @JvmStatic
    fun reset() {
        synchronized(lock) {
            generation = 0
            nextId = 1
            overflowed = 0
            unpaired = 0
            stale = 0
            coalesced = 0
            highWater = 0
            metadata.clear()
            available.clear()
            latest = null
        }
    }
}
