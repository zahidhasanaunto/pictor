package dev.pictor.video

/**
 * Pairs Media3's frame metadata with the frames the renderer actually consumes.
 *
 * `SurfaceTexture.timestamp` is a monotonic release stamp, not clip time — it
 * reads as system uptime and says nothing about where in the media a frame sits.
 * The clip's presentation time only exists on Media3's side, in
 * `VideoFrameMetadataListener`, which fires just before each frame is released
 * to the surface. `onFrameAvailable` follows, in the same order, so the queue is
 * FIFO and the pairing is positional.
 *
 * **Generation is what makes that safe across a seek.** A seek or a source
 * change invalidates every frame already queued and any still in flight; without
 * a generation the renderer would pair a new frame with an old clip's timestamp
 * and report a position that never existed. Entries from a superseded
 * generation are dropped rather than handed out.
 *
 * Bounded: the queue holds at most [CAPACITY] entries. A renderer that stalls
 * must not make this grow without limit, and the oldest entries are the ones
 * least worth keeping.
 */
internal object FrameClock {

    /** A few frames' worth of pipeline depth, and no more. */
    private const val CAPACITY = 32

    private val lock = Any()
    private val presentationUs = ArrayDeque<Long>()
    private val releaseNs = ArrayDeque<Long>()
    private val generations = ArrayDeque<Int>()

    @Volatile
    var generation: Int = 0
        private set

    /** Everything queued belongs to the clip that has just been replaced. */
    @JvmStatic
    fun bump() {
        synchronized(lock) {
            generation += 1
            presentationUs.clear()
            releaseNs.clear()
            generations.clear()
        }
    }

    /** From `VideoFrameMetadataListener`, just before the frame is released. */
    @JvmStatic
    fun offer(ptsUs: Long, scheduledReleaseNs: Long) {
        synchronized(lock) {
            if (presentationUs.size >= CAPACITY) {
                presentationUs.removeFirst()
                releaseNs.removeFirst()
                generations.removeFirst()
            }
            presentationUs.addLast(ptsUs)
            releaseNs.addLast(scheduledReleaseNs)
            generations.addLast(generation)
        }
    }

    /**
     * The metadata for the frame the renderer just consumed.
     *
     * Returns `[presentationTimeUs, scheduledReleaseNs, generation]`, or null
     * when nothing of the current generation is queued — which is the honest
     * answer straight after a seek, and better than a stale pairing.
     */
    @JvmStatic
    fun take(): LongArray? {
        synchronized(lock) {
            while (presentationUs.isNotEmpty() && generations.first() != generation) {
                presentationUs.removeFirst()
                releaseNs.removeFirst()
                generations.removeFirst()
            }
            if (presentationUs.isEmpty()) return null
            return longArrayOf(
                presentationUs.removeFirst(),
                releaseNs.removeFirst(),
                generation.toLong(),
            )
        }
    }

    @JvmStatic
    fun depth(): Int = synchronized(lock) { presentationUs.size }

    @JvmStatic
    fun reset() {
        synchronized(lock) {
            generation = 0
            presentationUs.clear()
            releaseNs.clear()
            generations.clear()
        }
    }
}
