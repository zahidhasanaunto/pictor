package dev.pictor.video

import android.graphics.ImageFormat
import android.hardware.HardwareBuffer
import android.media.ImageReader
import android.view.Surface

/**
 * Presentation lanes, owned by the process rather than by a playback session.
 *
 * **Why this exists.** Skia 2.2.12's `SkImage.dispose()` is a no-op on native:
 * an imported image's GL texture and `EGLImage` are released only when Hermes
 * collects the host object, which on the UI runtime does not happen. Every
 * `ImageReader` we destroy therefore strands the textures imported from its
 * buffers — measured at 26.9 MB per session, growing without bound.
 *
 * Keeping the reader and its buffers alive turns that into a one-off. The same
 * `AHardwareBuffer` addresses come back, the cached `SkImage`s stay valid, and
 * a session imports nothing at all after the first.
 *
 * A session still owns its `MediaExtractor`, `MediaCodec`, `AudioTrack` and
 * timeline, and still balances its own leases: every `Image` it acquires is
 * closed before it returns the lane. What stays resident is the pool, and only
 * the pool.
 *
 * **Bounded at two lanes**, which is what seamless clip handoff needs — one
 * playing, one prewarmed — and no more. There is deliberately no lane per
 * source, resolution or project: a lane whose geometry does not match is
 * *recreated*, not added to.
 */
internal class PresentationLane private constructor(
    val id: Int,
    val width: Int,
    val height: Int,
    val poolSize: Int,
) {
    /**
     * Bumped whenever this lane's reader is rebuilt.
     *
     * The renderer keys its imported images on it. A rebuilt reader means new
     * buffers at addresses the old images do not describe, and an image from
     * the previous generation must never be shown.
     */
    var generation: Int = 0
        private set

    private var reader: ImageReader = newReader(width, height, poolSize)

    @Volatile
    var busy: Boolean = false
        private set

    fun reader(): ImageReader = reader

    fun surface(): Surface = reader.surface

    /** Does this lane already have the geometry a new session needs? */
    fun matches(w: Int, h: Int, size: Int): Boolean =
        width == w && height == h && poolSize == size

    /**
     * Rebuild for different geometry.
     *
     * Everything imported from the old buffers is stranded, because 2.2.12
     * cannot release it. That is the cost of a resolution change, paid once per
     * change rather than once per session, and it is why lanes are matched
     * before they are rebuilt.
     */
    private fun rebuild(w: Int, h: Int, size: Int): PresentationLane {
        runCatching { reader.close() }
        generation += 1
        return PresentationLane(id, w, h, size).also { it.generation = generation }
    }

    private companion object {
        fun newReader(w: Int, h: Int, size: Int): ImageReader =
            ImageReader.newInstance(
                w,
                h,
                ImageFormat.PRIVATE,
                size,
                // Not optional: without it the buffer is allocated for the
                // codec's own consumption and Skia cannot sample it.
                HardwareBuffer.USAGE_GPU_SAMPLED_IMAGE,
            )
    }

    /** Only [PresentationPool] builds these. */
    internal object Factory {
        fun create(id: Int, w: Int, h: Int, size: Int) = PresentationLane(id, w, h, size)
        fun rebuild(lane: PresentationLane, w: Int, h: Int, size: Int) = lane.rebuild(w, h, size)
        fun setBusy(lane: PresentationLane, value: Boolean) {
            lane.busy = value
        }
    }
}

/**
 * The process-wide set of lanes. At most [MAX_LANES].
 *
 * Acquisition is deterministic: an idle lane with matching geometry first, then
 * an idle lane rebuilt to fit, and otherwise a refusal. A third concurrent
 * owner is an error, not a queue — silently allocating one would be exactly the
 * unbounded growth this exists to prevent.
 */
internal object PresentationPool {
    /** Current clip and prewarmed next clip. Nothing needs a third. */
    const val MAX_LANES = 2

    private val lanes = ArrayList<PresentationLane>(MAX_LANES)

    @Synchronized
    fun acquire(width: Int, height: Int, poolSize: Int): PresentationLane {
        lanes.firstOrNull { !it.busy && it.matches(width, height, poolSize) }?.let {
            PresentationLane.Factory.setBusy(it, true)
            return it
        }
        if (lanes.size < MAX_LANES) {
            val lane = PresentationLane.Factory.create(lanes.size, width, height, poolSize)
            lanes.add(lane)
            PresentationLane.Factory.setBusy(lane, true)
            return lane
        }
        val idle = lanes.firstOrNull { !it.busy }
            ?: throw IllegalStateException(
                "both presentation lanes are in use; release one before preparing a third",
            )
        val rebuilt = PresentationLane.Factory.rebuild(idle, width, height, poolSize)
        lanes[lanes.indexOf(idle)] = rebuilt
        PresentationLane.Factory.setBusy(rebuilt, true)
        return rebuilt
    }

    @Synchronized
    fun release(lane: PresentationLane) {
        PresentationLane.Factory.setBusy(lane, false)
    }

    /** Lanes currently held by a session. Diagnostics. */
    @Synchronized
    fun busyCount(): Int = lanes.count { it.busy }

    @Synchronized
    fun laneCount(): Int = lanes.size
}
