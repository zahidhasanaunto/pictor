package dev.pictor.video

/**
 * Pairs Media3's frame metadata with the frames the renderer actually consumes.
 *
 * `SurfaceTexture.timestamp` is a monotonic release stamp, not clip time — it
 * reads as system uptime. The clip's presentation time exists only on Media3's
 * side, in `VideoFrameMetadataListener`, which fires immediately before each
 * frame is released to the surface. `onFrameAvailable` follows in the same
 * order, so the queue is FIFO and the pairing is positional: **one consumed
 * frame takes exactly one sample.**
 *
 * Each sample is built where the metadata arrives, from [PlaybackAnchor], so
 * the position it carries belongs to the same instant as the frame. Reading the
 * player directly would need a thread hop, and that hop lands inside the
 * measurement rather than outside it.
 *
 * **Generation is what makes the pairing safe.** A seek, a source change or a
 * release invalidates everything queued and anything still in flight; without
 * it a new frame would take an old clip's timestamp and publish a position that
 * never existed. Stale entries are dropped rather than handed out, and when
 * nothing of the current generation is queued the renderer is told so — a
 * refusal, not a guess.
 *
 * Bounded at [CAPACITY]. A renderer that stalls must not make this grow, and
 * the oldest entries are the ones least worth keeping; [overflowed] counts what
 * was dropped so a silent loss is visible.
 *
 * **Every method is `@JvmStatic`.** A Kotlin `object`'s members are instance
 * methods on `INSTANCE`, so `GetStaticMethodID` returns null without the
 * annotation, and JNI aborts the whole process with
 * `JNI DETECTED ERROR IN APPLICATION: mid == null` — no Java stack, and a
 * message that names the JNI call rather than the missing annotation.
 */
internal object FrameClock {

    /** A few frames of pipeline depth, and no more. */
    const val CAPACITY = 32

    /** The fields of one paired sample, in the order [take] returns them. */
    const val FIELDS = 8

    private val lock = Any()
    private val queue = ArrayDeque<LongArray>()

    @Volatile
    var generation: Int = 0
        private set

    /** Metadata callbacks dropped because the queue was full. */
    @Volatile
    var overflowed: Long = 0
        private set

    /** Frames consumed with no sample of the current generation to pair. */
    @Volatile
    var unpaired: Long = 0
        private set

    /** Samples discarded because their generation had been superseded. */
    @Volatile
    var stale: Long = 0
        private set

    @Volatile
    var highWater: Int = 0
        private set

    /** Everything queued belongs to the clip that has just been replaced. */
    @JvmStatic
    fun bump() {
        synchronized(lock) {
            generation += 1
            stale += queue.size
            queue.clear()
        }
    }

    /**
     * From `VideoFrameMetadataListener`, just before the frame is released.
     *
     * The sample is built here, on the thread that knows the frame, and is
     * immutable from this point on.
     */
    @JvmStatic
    fun offer(ptsUs: Long, scheduledReleaseNs: Long) {
        val now = System.nanoTime()
        val anchor = PlaybackAnchor.latest()
        val sample = longArrayOf(
            generation.toLong(),
            ptsUs,
            // The position at the instant this frame will be **displayed**,
            // not at the instant its metadata arrived.
            //
            // The listener fires before the frame is released, so the playhead
            // at that moment is behind where it will be on screen. Comparing
            // against it measures render-ahead — about two frames — and reads
            // as a synchronisation error that is not there. `releaseTimeNs` is
            // in the same `System.nanoTime` domain, so extrapolating to it asks
            // the right question: where is the playhead when this frame is
            // shown, against the frame's own presentation time.
            PlaybackAnchor.positionAt(scheduledReleaseNs),
            scheduledReleaseNs,
            now,
            (anchor.rate * 1000).toLong(),
            stateBits(anchor),
            0L,
        )
        synchronized(lock) {
            if (queue.size >= CAPACITY) {
                queue.removeFirst()
                overflowed += 1
            }
            queue.addLast(sample)
            if (queue.size > highWater) highWater = queue.size
        }
    }

    private fun stateBits(anchor: PlaybackAnchor.Sample): Long {
        var bits = 0L
        if (anchor.playing) bits = bits or 1L
        if (anchor.buffering) bits = bits or 2L
        if (anchor.discontinuity) bits = bits or 4L
        return bits
    }

    /**
     * The sample for the frame the renderer just consumed, or null.
     *
     * Null is the honest answer straight after a seek, when nothing of the
     * current generation has arrived yet. A stale pairing would be worse.
     */
    @JvmStatic
    fun take(): LongArray? {
        synchronized(lock) {
            while (queue.isNotEmpty() && queue.first()[0] != generation.toLong()) {
                queue.removeFirst()
                stale += 1
            }
            if (queue.isEmpty()) {
                unpaired += 1
                return null
            }
            return queue.removeFirst()
        }
    }

    @JvmStatic
    fun depth(): Int = synchronized(lock) { queue.size }

    /** Counters for a throttled read: overflowed, unpaired, stale, highWater. */
    @JvmStatic
    fun counters(): LongArray =
        longArrayOf(overflowed, unpaired, stale, highWater.toLong(), generation.toLong())

    @JvmStatic
    fun reset() {
        synchronized(lock) {
            generation = 0
            overflowed = 0
            unpaired = 0
            stale = 0
            highWater = 0
            queue.clear()
        }
    }
}
