/**
 * Whether to latch this frame now, or wait for the time it was asked for.
 *
 * ## Why this is its own decision
 *
 * `releaseOutputBuffer(index, releaseTimeNs)` hands the surface a buffer with a
 * desired present time in the future. Nothing downstream was enforcing it: the
 * consumer latched the instant a buffer was queued and Skia drew it on the next
 * pass, so the picture ran about 34 ms ahead of the sound. This is where that
 * schedule is honoured, because the latch is the last moment this process
 * controls.
 *
 * ## Transport state, never a gap
 *
 * The first version inferred "are we streaming" from the time since the last
 * latch, and that was wrong in both directions. A clip seam produces a callback
 * gap while playback is perfectly continuous, so pacing disengaged exactly
 * where it mattered and frames latched 33.5 ms early at every seam. A slow
 * first frame after a seek produced no gap at all and looked like a stream,
 * which deadlocked against the readiness gate waiting for that same frame.
 *
 * So the producer says whether it is streaming, and says it by returning a due
 * time of zero when it is not. Startup, an explicit seek and a resume all go
 * through the first-frame readiness path; a seam does not, because playback
 * never stopped.
 *
 * ## Deferring, not blocking
 *
 * A frame that is not due yet is left pending and the tick returns. The next
 * frame callback asks again. Nothing sleeps and nothing spins on the UI/GL
 * thread — the wait costs one comparison per vsync.
 *
 * @experimental
 */

/** @experimental */
export interface PacingDecision {
  /** Latch on this tick. */
  latch: boolean
  /**
   * The due time was implausibly far ahead and was disregarded.
   *
   * An unlatched frame keeps its buffer. Hold enough of them and the queue
   * fills, `onFrameAvailable` stops, and the picture freezes with the producer
   * looking healthy — which is exactly how this pipeline failed once already.
   * A bad timestamp must not be able to cause that.
   */
  rejectedSchedule: boolean
}

/**
 * How far ahead a due time may be and still be believed.
 *
 * Eight frames at 30 fps. Beyond that it is a timestamp problem rather than a
 * schedule, and obeying it would risk starving the queue.
 *
 * @experimental
 */
export const MAX_PRESENTATION_LEAD_NS = 250e6

/** @experimental */
export function pacingDecision(
  /** The pending frame's intended presentation time; 0 when not streaming. */
  dueNs: number,
  nowNs: number,
  /**
   * How many frames are outstanding.
   *
   * More than one means a newer frame has already arrived behind the one being
   * held, and `updateTexImage` coalesces — so continuing to wait does not delay
   * the held frame, it discards it. Measured, deferring with a frame queued
   * behind dropped every second frame in a 1x clip: the displayed timestamp
   * stepped 66.7 ms where the source runs at 33.3 ms, and the picture fell up
   * to 88 ms behind the sound.
   */
  depth = 0,
  /**
   * The lead limit, as a literal rather than a captured constant.
   *
   * A worklet's default parameters are evaluated on the UI runtime, where a
   * module-level binding from another file is not in scope: referencing
   * `MAX_PRESENTATION_LEAD_NS` here crashed the process with
   * `CppException: Property 'MAX_PRESENTATION_LEAD_NS' doesn't exist`. The
   * exported constant is the same number and a test holds them together.
   */
  maxLeadNs: number = 250e6,
): PacingDecision {
  'worklet'
  // Zero is the producer saying "no schedule applies": not streaming, or no
  // frame pending. Either way the frame is wanted as soon as it exists.
  if (dueNs <= 0) return { latch: true, rejectedSchedule: false }
  // A frame with another already behind it cannot be held: the wait would
  // coalesce it away rather than schedule it.
  if (depth > 1) return { latch: true, rejectedSchedule: false }
  const leadNs = dueNs - nowNs
  if (leadNs <= 0) return { latch: true, rejectedSchedule: false }
  if (leadNs > maxLeadNs) return { latch: true, rejectedSchedule: true }
  return { latch: false, rejectedSchedule: false }
}
