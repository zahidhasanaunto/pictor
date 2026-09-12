/**
 * Moving, scaling and rotating an overlay — drafted on the UI runtime,
 * committed once.
 *
 * ## Why the draft is not the document
 *
 * A finger produces a sample per frame. Dispatching each one would put sixty
 * commands a second through the reducer and sixty entries into history, so
 * undo would step backwards through a drag one frame at a time. The gesture
 * therefore keeps its own transform on the UI runtime and the document learns
 * about it exactly once, on release.
 *
 * ## Why a gesture that changed nothing dispatches nothing
 *
 * Three cases reach release with the overlay where it started: a cancelled
 * gesture, a drag returned to its anchor, and a tap that registered as a
 * zero-distance pan. All three must leave the project untouched — not patched
 * with an identical transform. `overlay/patch` builds a new object whatever it
 * is handed, so a no-op patch would still make a history entry and an undo that
 * appears to do nothing. The refusal has to happen here, before dispatching.
 *
 * ## Clamping
 *
 * Only to the rules that already exist in `checkTransform`: `x` and `y` within
 * ±3 of the normalised canvas, `scale` positive and finite, `rotation` finite.
 * No new limits are invented here — a gesture that clamped position to 0..1
 * would make it impossible to place text half off the frame, which is a
 * composition choice the document format deliberately allows.
 *
 * @experimental
 */

/** The document's placement, as `VideoTransform` stores it. @experimental */
export interface OverlayTransform {
  x: number
  y: number
  scale: number
  rotation: number
  flipX?: boolean
  flipY?: boolean
}

/**
 * The bound `checkTransform` enforces on normalised placement.
 *
 * Mirrored rather than imported because this runs in a worklet and
 * `@pictor-sdk/video-core`'s validator is not worklet-safe. Kept identical on
 * purpose; a gesture that allowed more would produce documents that fail their
 * own validation.
 */
export const PLACEMENT_BOUND = 3

/** Smallest scale that is still positive at single precision. @experimental */
const MIN_SCALE = 1e-4

function clamp(value: number, low: number, high: number): number {
  'worklet'
  return value < low ? low : value > high ? high : value
}

/**
 * A transform the document will accept, from one a gesture produced.
 *
 * Non-finite input is not clamped, it is rejected back to the anchor: `NaN`
 * arrives from a degenerate pinch (two fingers at the same point) and clamping
 * it would silently move the overlay to a bound rather than leaving it alone.
 *
 * @experimental
 */
export function clampOverlayTransform(
  next: OverlayTransform,
  anchor: OverlayTransform,
): OverlayTransform {
  'worklet'
  const finite = (v: number, fallback: number) => (Number.isFinite(v) ? v : fallback)
  return {
    ...next,
    x: clamp(finite(next.x, anchor.x), -PLACEMENT_BOUND, PLACEMENT_BOUND),
    y: clamp(finite(next.y, anchor.y), -PLACEMENT_BOUND, PLACEMENT_BOUND),
    // Positive and finite is the whole rule. There is no upper bound in the
    // format, and inventing one here would cap how large text may be set.
    scale: Math.max(MIN_SCALE, finite(next.scale, anchor.scale)),
    rotation: finite(next.rotation, anchor.rotation),
  }
}

/**
 * The transform a live gesture is showing.
 *
 * Translation is in **preview pixels** and normalised by the preview's size, so
 * a finger that crosses half the preview moves the overlay half the canvas
 * whatever the device's resolution. Scale and rotation are relative to the
 * anchor, which is how the platform's pinch and rotation gestures report.
 *
 * @experimental
 */
export function draftOverlayTransform(options: {
  anchor: OverlayTransform
  /** Pan in preview pixels. */
  translationX: number
  translationY: number
  /** Preview size in pixels; the normaliser. */
  previewWidth: number
  previewHeight: number
  /** Pinch factor, 1 for no change. */
  scaleFactor: number
  /** Rotation delta in radians. */
  rotationDelta: number
}): OverlayTransform {
  'worklet'
  const { anchor } = options
  // A preview with no area cannot normalise anything; the anchor is the honest
  // answer, not a division by zero.
  const dx = options.previewWidth > 0 ? options.translationX / options.previewWidth : 0
  const dy = options.previewHeight > 0 ? options.translationY / options.previewHeight : 0
  return clampOverlayTransform(
    {
      ...anchor,
      x: anchor.x + dx,
      y: anchor.y + dy,
      scale: anchor.scale * options.scaleFactor,
      rotation: anchor.rotation + options.rotationDelta,
    },
    anchor,
  )
}

/**
 * How close two transforms must be to count as unchanged.
 *
 * Placement is normalised, so this is a fraction of the canvas — about a
 * thousandth, well under a pixel on any preview. Rotation is radians.
 */
const EPSILON = 1e-6

/** Did a gesture actually change anything? @experimental */
export function overlayTransformChanged(
  next: OverlayTransform,
  anchor: OverlayTransform,
): boolean {
  'worklet'
  return (
    Math.abs(next.x - anchor.x) > EPSILON ||
    Math.abs(next.y - anchor.y) > EPSILON ||
    Math.abs(next.scale - anchor.scale) > EPSILON ||
    Math.abs(next.rotation - anchor.rotation) > EPSILON
  )
}

/**
 * What a released gesture should do: one patch, or nothing.
 *
 * `null` means dispatch nothing — a cancellation, a reversal to the anchor, or
 * a gesture that never moved. The caller does not get to decide; if it did,
 * "cancelled" and "moved back to where it started" would be two code paths that
 * have to agree forever.
 *
 * @experimental
 */
export function commitOverlayTransform(options: {
  anchor: OverlayTransform
  draft: OverlayTransform
  /** True when the platform reported the gesture as cancelled. */
  cancelled?: boolean
}): OverlayTransform | null {
  'worklet'
  if (options.cancelled === true) return null
  const settled = clampOverlayTransform(options.draft, options.anchor)
  if (!overlayTransformChanged(settled, options.anchor)) return null
  return settled
}

/**
 * The command a committed transform becomes.
 *
 * Built here rather than by the host. A host acquires media and owns the store;
 * it does not decide how a placement is written into a document — that is the
 * library's, and `overlay/patch` is the existing branch for it, so a transform
 * gesture adds nothing to the closed command set.
 *
 * Returning the command instead of dispatching keeps this package free of any
 * store: the caller dispatches into whatever it owns.
 *
 * @experimental
 */
export function overlayTransformCommand(
  overlayId: string,
  transform: OverlayTransform,
): { type: 'overlay/patch'; id: string; patch: { transform: OverlayTransform } } {
  return { type: 'overlay/patch', id: overlayId, patch: { transform } }
}

/**
 * The command a committed retime becomes.
 *
 * `overlay/move` when only the start moved and `overlay/trim` when the duration
 * did — the existing branches, chosen from what actually changed rather than
 * from which gesture the person used.
 *
 * @experimental
 */
export function overlaySpanCommand(
  overlayId: string,
  anchor: { start: number; duration: number },
  next: { start: number; duration: number },
):
  | { type: 'overlay/move'; id: string; start: number }
  | { type: 'overlay/trim'; id: string; start: number; duration: number } {
  if (next.duration === anchor.duration) {
    return { type: 'overlay/move', id: overlayId, start: next.start }
  }
  return { type: 'overlay/trim', id: overlayId, start: next.start, duration: next.duration }
}
