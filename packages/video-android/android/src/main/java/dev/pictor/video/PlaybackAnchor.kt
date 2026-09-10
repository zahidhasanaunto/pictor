package dev.pictor.video

/**
 * The player's position, sampled on its own thread and extrapolated elsewhere.
 *
 * `ExoPlayer` may only be read from the application thread, and measuring
 * synchronisation with a `post` and a latch puts a thread hop *inside the
 * measurement*: the position arrives from later than the frame it is compared
 * against. So the position is published as an anchor — `(positionUs,
 * monotonicNs, rate)` — and readers extrapolate.
 *
 * **The anchor is only as good as its granularity.** `Player.currentPosition`
 * does not advance continuously; it is itself derived, and between its updates
 * it can return a value already behind real time. Extrapolating forward from a
 * stale value yields a position that is too low, which shows up as a constant
 * positive bias in any offset computed against it. [granularity] measures that
 * directly rather than leaving it as a suspicion — how often the value changes,
 * how big its steps are, and how old the anchor was when it was used.
 *
 * Lock-free: one immutable [Sample] behind a volatile reference. Readers on the
 * render path never block and never see a half-written value.
 */
internal object PlaybackAnchor {

    /** `System.nanoTime`, or a test's clock. Read through [nowNs]. */
    @Volatile
    var clock: () -> Long = { System.nanoTime() }

    fun nowNs(): Long = clock()

    /**
     * An instant of player state. Immutable; replaced, never mutated.
     *
     * @param positionUs media position at [monotonicNs]
     * @param monotonicNs when the position was read, on the same clock as
     *   `VideoFrameMetadataListener`'s `releaseTimeNs`
     * @param rate playback speed, so extrapolation tracks 0.5× and 2×
     * @param playing whether the clock is advancing at all
     * @param buffering a stall, during which extrapolation is meaningless
     * @param discontinuity a seek or source change has invalidated what came
     *   before
     */
    data class Sample(
        val positionUs: Long,
        val monotonicNs: Long,
        val rate: Float,
        val playing: Boolean,
        val buffering: Boolean,
        val discontinuity: Boolean,
        val generation: Int,
        /**
         * The playlist window [positionUs] is measured within.
         *
         * Carried because the position is window-local: a reader converting to
         * project time needs to know which window it belongs to, and reading
         * that separately would pair a position with an index from a different
         * instant.
         */
        val windowIndex: Int = 0,
    )

    /** What the anchor's own resolution is, measured rather than assumed. */
    data class Granularity(
        /** Anchor publications so far. */
        val publications: Long,
        /** Publications where the position actually moved. */
        val changes: Long,
        /** Largest observed jump between consecutive distinct positions, µs. */
        val maxStepUs: Long,
        /** Sum of steps, for a mean. */
        val totalStepUs: Long,
        /** Longest the position stayed unchanged, in nanoseconds. */
        val maxStaleNs: Long,
    )

    private val EMPTY = Sample(0, 0, 1f, false, false, false, 0, 0)

    @Volatile
    private var current = EMPTY

    @Volatile
    private var publications = 0L

    @Volatile
    private var changes = 0L

    @Volatile
    private var maxStepUs = 0L

    @Volatile
    private var totalStepUs = 0L

    @Volatile
    private var maxStaleNs = 0L

    @Volatile
    private var lastChangeNs = 0L

    @JvmStatic
    fun publish(sample: Sample) {
        val previous = current
        publications += 1
        if (sample.positionUs != previous.positionUs) {
            changes += 1
            val step = kotlin.math.abs(sample.positionUs - previous.positionUs)
            if (previous.monotonicNs != 0L) {
                totalStepUs += step
                if (step > maxStepUs) maxStepUs = step
                val stale = sample.monotonicNs - lastChangeNs
                if (lastChangeNs != 0L && stale > maxStaleNs) maxStaleNs = stale
            }
            lastChangeNs = sample.monotonicNs
        }
        current = sample
    }

    @JvmStatic
    fun latest(): Sample = current

    @JvmStatic
    fun granularity(): Granularity =
        Granularity(publications, changes, maxStepUs, totalStepUs, maxStaleNs)

    /** How old the anchor was at [atNs], in nanoseconds. */
    @JvmStatic
    fun ageNs(atNs: Long): Long {
        val anchor = current
        if (anchor.monotonicNs == 0L) return 0
        return atNs - anchor.monotonicNs
    }

    /**
     * Where the playhead is at [atMonotonicNs], from the newest anchor.
     *
     * Returns the anchor unextrapolated when paused or buffering: the clock is
     * not advancing then, and pretending otherwise would invent a position.
     * Extrapolating backwards is allowed — a frame's release time can precede
     * the newest anchor — because refusing would bias the result toward late.
     */
    @JvmStatic
    fun positionAt(atMonotonicNs: Long): Long {
        val anchor = current
        if (!anchor.playing || anchor.buffering || anchor.monotonicNs == 0L) {
            return anchor.positionUs
        }
        val elapsedNs = atMonotonicNs - anchor.monotonicNs
        return anchor.positionUs + (elapsedNs / 1000.0 * anchor.rate).toLong()
    }

    @JvmStatic
    fun reset() {
        current = EMPTY
        publications = 0
        changes = 0
        maxStepUs = 0
        totalStepUs = 0
        maxStaleNs = 0
        lastChangeNs = 0
        clock = { System.nanoTime() }
    }
}
