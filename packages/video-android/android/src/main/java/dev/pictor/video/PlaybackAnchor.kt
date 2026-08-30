package dev.pictor.video

/**
 * The player's position, sampled on its own thread and extrapolated elsewhere.
 *
 * `ExoPlayer` may only be read from the application thread, and the first
 * attempt at measuring synchronisation did that with a `post` and a latch. That
 * put a thread hop *inside the measurement*: the position came from later than
 * the frame it was compared against, and the difference showed up as tail
 * latency that belonged to the instrument rather than to playback.
 *
 * So the position is published as an anchor — a `(positionUs, monotonicNs)`
 * pair with the rate — and anyone who needs the position at some other instant
 * extrapolates from it. That is exactly how the custom backend read its audio
 * clock, which is what makes the two figures comparable at all.
 *
 * Everything here is lock-free by construction: one immutable [Sample] behind a
 * volatile reference. Readers on the render path never block, and never see a
 * half-written value.
 */
internal object PlaybackAnchor {

    /**
     * An instant of player state. Immutable; replaced, never mutated.
     *
     * @param positionUs media position at [monotonicNs]
     * @param monotonicNs `System.nanoTime` when the position was read
     * @param rate playback speed, so extrapolation tracks 0.5× and 2×
     * @param playing whether the clock is advancing at all
     * @param buffering a stall, during which extrapolation is not meaningful
     * @param discontinuity set when a seek or source change has invalidated
     *   what came before, and cleared once a frame of the new generation lands
     */
    data class Sample(
        val positionUs: Long,
        val monotonicNs: Long,
        val rate: Float,
        val playing: Boolean,
        val buffering: Boolean,
        val discontinuity: Boolean,
        val generation: Int,
    )

    @Volatile
    private var current = Sample(0, 0, 1f, false, false, false, 0)

    fun publish(sample: Sample) {
        current = sample
    }

    fun latest(): Sample = current

    /**
     * Where the playhead is at [atMonotonicNs], from the newest anchor.
     *
     * Returns the anchor unextrapolated when paused or buffering: the clock is
     * not advancing then, and pretending otherwise would invent a position.
     */
    fun positionAt(atMonotonicNs: Long): Long {
        val anchor = current
        if (!anchor.playing || anchor.buffering || anchor.monotonicNs == 0L) {
            return anchor.positionUs
        }
        val elapsedNs = atMonotonicNs - anchor.monotonicNs
        if (elapsedNs <= 0) return anchor.positionUs
        return anchor.positionUs + (elapsedNs / 1000.0 * anchor.rate).toLong()
    }

    fun reset() {
        current = Sample(0, 0, 1f, false, false, false, 0)
    }
}
