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
 * **The codec belongs to the lane, not to the session**, and that is not a
 * stylistic choice. The buffers belong to the `Surface`'s `BufferQueue`, whose
 * slots are freed when the *producer* disconnects. Keeping the reader alive
 * while each session built its own `MediaCodec` was measured and reused
 * nothing: five sessions drew forty-five distinct buffer addresses from one
 * never-closed reader. Holding the codec's connection open is what preserves
 * the addresses.
 *
 * A session therefore owns its `MediaExtractor`, `AudioTrack`, native ring and
 * timeline, and binds them to the lane's decoder. It still balances its own
 * leases: every `Image` it acquires is closed before it unbinds.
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

    /**
     * The decode half, created once and kept for the lane's life.
     *
     * Sessions bind and unbind; the codec's connection to [surface] is what
     * keeps the buffer queue's slots, and therefore what makes an imported
     * `SkImage` reusable rather than re-imported.
     */
    var decoder: VideoDecoder? = null

    /**
     * One retained reference per distinct buffer, for the lane's whole life.
     *
     * An address is not an identity unless something holds the allocation. We
     * used to close our reference every frame; the `EGLImage` kept the memory
     * alive, but the queue was still free to recycle the slot, so after a
     * producer reconnect the *same address* could name a different allocation.
     * A cached texture then sampled memory the codec was no longer writing —
     * flat green frames, with timing metrics that looked perfect.
     *
     * Pinning one reference per address makes the address mean what the cache
     * assumes it means. Bounded by [poolSize], which is the point.
     */
    private val pinned = HashMap<Long, HardwareBuffer>()

    /**
     * Retain [buffer] if this address is new, and say whether it was.
     *
     * The caller keeps ownership of its own reference either way.
     */
    @Synchronized
    fun pin(address: Long, buffer: HardwareBuffer): Boolean {
        if (pinned.containsKey(address)) return false
        // A duplicate of the caller's handle, so its lifetime is ours.
        pinned[address] = buffer
        return true
    }

    @Synchronized
    fun pinnedCount(): Int = pinned.size

    /** Only when the lane itself goes. */
    @Synchronized
    private fun unpinAll() {
        for (buffer in pinned.values) runCatching { buffer.close() }
        pinned.clear()
    }

    /**
     * Record that the buffers were reallocated under us.
     *
     * A format change forces the codec to reconnect, which frees the queue's
     * slots. Everything imported from the old addresses is unreachable, so the
     * generation moves and the renderer drops it.
     */
    fun noteReallocation() {
        generation += 1
    }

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
        decoder?.closeLane()
        decoder = null
        unpinAll()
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
