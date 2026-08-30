import { MICROS_PER_SECOND, type Micros } from './time'
import { clipDuration, MIN_CLIP_MICROS, type ClipPlacement } from './timeline'
import { type VideoClip } from './types'

/**
 * Where things are on a timeline strip, in pixels.
 *
 * Every one of these is a pure function of a viewport and a time. That is the
 * point: a timeline's arithmetic is small, wrong in ways that are invisible
 * until a gesture feels off, and impossible to test through a rendered
 * component. Trim clamping, pinch focus and autoscroll are all here rather than
 * in a gesture handler, so `@pictor/video-ui` composes them and does not
 * reinvent them, and so a host writing its own timeline gets them for free.
 *
 * **Pixels exist here and in renderers, nowhere else.** The document stays in
 * microseconds and normalised units, exactly as the image editor's does.
 *
 * @experimental
 */

/** What the user can see, and at what scale. @experimental */
export interface TimelineViewport {
  /** Horizontal scale. The one number a zoom gesture changes. */
  pxPerSecond: number
  /** How wide the strip is on screen. */
  widthPx: number
  /** How far it is scrolled, in pixels from timeline zero. */
  scrollPx: number
}

/** A horizontal span on screen. @experimental */
export interface Span {
  x: number
  width: number
}

/**
 * Timeline time → pixels from timeline zero.
 *
 * Multiplies before dividing. `(us / 1e6) * pxPerSecond` produces 7.000000000001
 * for a time that came from exactly 7 px, and that error survives into layout
 * values, memo keys and anything that compares two positions — a whole class of
 * "the strip jitters by a fraction of a pixel" with no visible cause.
 */
export function usToPx(timeUs: Micros, view: TimelineViewport): number {
  return (timeUs * view.pxPerSecond) / MICROS_PER_SECOND
}

/** Pixels from timeline zero → timeline time. @experimental */
export function pxToUs(px: number, view: TimelineViewport): Micros {
  return Math.round((px / view.pxPerSecond) * MICROS_PER_SECOND)
}

/**
 * The span of time the viewport shows.
 *
 * `padUs` fetches slightly beyond both edges, which is what a thumbnail strip
 * wants: a frame that is one pixel off-screen is about to be on it, and waiting
 * until it is visible to start decoding guarantees the user sees the gap.
 */
export function visibleRange(
  view: TimelineViewport,
  padUs: Micros = 0,
): { fromUs: Micros; toUs: Micros } {
  const from = pxToUs(view.scrollPx, view) - padUs
  const to = pxToUs(view.scrollPx + view.widthPx, view) + padUs
  return { fromUs: Math.max(0, from), toUs: Math.max(0, to) }
}

/**
 * Where a clip sits in the viewport.
 *
 * `x` may be negative — a clip scrolled off the left is still positioned, just
 * outside. Clamping it here would collapse every off-screen clip onto the left
 * edge, which is exactly wrong for a virtualised strip that needs to know how
 * far outside something is.
 */
export function clipRect(placement: ClipPlacement, view: TimelineViewport): Span {
  return {
    x: usToPx(placement.start, view) - view.scrollPx,
    width: usToPx(clipDuration(placement.clip), view),
  }
}

/**
 * The two trim handles, inside the clip's own bounds.
 *
 * They never overlap. A clip narrower than two handles would otherwise put the
 * right handle to the left of the left one, and a drag on either would jump —
 * so on a narrow clip they meet in the middle instead.
 */
export function trimHandleRects(
  placement: ClipPlacement,
  view: TimelineViewport,
  handleWidthPx: number,
): { left: Span; right: Span } {
  const rect = clipRect(placement, view)
  const width = Math.min(handleWidthPx, rect.width / 2)
  return {
    left: { x: rect.x, width },
    right: { x: rect.x + rect.width - width, width },
  }
}

/** The playhead's position in the viewport, in pixels. @experimental */
export function playheadX(timeUs: Micros, view: TimelineViewport): number {
  return usToPx(timeUs, view) - view.scrollPx
}

/**
 * Pull a time to a nearby edge, or leave it alone.
 *
 * A threshold of zero disables snapping, which is what a host wants when the
 * user is holding a modifier or has turned it off — expressed as a value rather
 * than as a second code path.
 */
export function snapTime(
  timeUs: Micros,
  edges: readonly Micros[],
  thresholdUs: Micros,
): Micros {
  if (thresholdUs <= 0) return timeUs
  let best = timeUs
  let bestDistance = thresholdUs
  for (const edge of edges) {
    const distance = Math.abs(edge - timeUs)
    // `<=` so that with two edges equally close the later one wins, which
    // matches the half-open boundary rule the rest of the package uses.
    if (distance <= bestDistance) {
      best = edge
      bestDistance = distance
    }
  }
  return best
}

/**
 * Where a trim handle should land, clamped to everything that constrains it.
 *
 * Four constraints at once, and the reason this is a function rather than four
 * `Math.min` calls at the call site: the edge cannot leave the source, cannot
 * cross the other edge, must leave at least {@link MIN_CLIP_MICROS}, and must
 * not go negative. A gesture handler that gets three of the four right produces
 * a clip that looks fine until one particular drag inverts it.
 *
 * Returns only the field that moved, ready for a `clip/trim` command.
 */
export function trimTo(
  clip: VideoClip,
  edge: 'left' | 'right',
  sourceTimeUs: Micros,
): { sourceIn?: Micros; sourceOut?: Micros } {
  // A clip whose source duration is unknown has no upper bound to enforce.
  // Inventing one would silently refuse trims on a source the host has not
  // probed yet.
  const sourceEnd = clip.metadata.duration
  if (edge === 'left') {
    const upper = clip.sourceOut - MIN_CLIP_MICROS
    return { sourceIn: Math.max(0, Math.min(sourceTimeUs, upper)) }
  }
  const lower = clip.sourceIn + MIN_CLIP_MICROS
  const capped = sourceEnd === undefined ? sourceTimeUs : Math.min(sourceTimeUs, sourceEnd)
  return { sourceOut: Math.max(lower, capped) }
}

/** The narrowest and widest usable scales. @experimental */
export const MIN_PX_PER_SECOND = 4
export const MAX_PX_PER_SECOND = 2000

/**
 * Keep a scale usable.
 *
 * Below the minimum a two-minute project is a few pixels wide and nothing can
 * be grabbed; above the maximum a single frame is wider than the screen and
 * scrolling becomes meaningless.
 */
export function clampZoom(pxPerSecond: number): number {
  if (!Number.isFinite(pxPerSecond)) return MIN_PX_PER_SECOND
  return Math.min(MAX_PX_PER_SECOND, Math.max(MIN_PX_PER_SECOND, pxPerSecond))
}

/**
 * Zoom about a focal point, keeping the time under it fixed.
 *
 * This is what makes a pinch feel attached to the content. Scaling without
 * moving the scroll zooms about the left edge instead, and the timeline appears
 * to slide out from under the fingers.
 */
export function zoomAbout(
  view: TimelineViewport,
  factor: number,
  focusPx: number,
): TimelineViewport {
  const pxPerSecond = clampZoom(view.pxPerSecond * factor)
  const focusTimeUs = pxToUs(view.scrollPx + focusPx, view)
  const next = { ...view, pxPerSecond }
  const scrollPx = Math.max(0, usToPx(focusTimeUs, next) - focusPx)
  return { ...next, scrollPx }
}

/** Fastest autoscroll, in pixels per second. @experimental */
export const MAX_AUTOSCROLL_PX_PER_SECOND = 600

/**
 * How fast to scroll while a drag sits near an edge.
 *
 * Negative pulls left, positive right, zero in the comfortable middle. It ramps
 * with proximity so a drag just inside the margin creeps and one at the very
 * edge moves properly, and it is **bounded**: a finger dragged well past the
 * edge should not fling the timeline into next week, which an unclamped
 * proportional velocity does.
 */
export function autoscrollVelocity(
  pointerX: number,
  view: TimelineViewport,
  marginPx: number,
): number {
  if (marginPx <= 0) return 0
  const clamped = Math.max(0, Math.min(pointerX, view.widthPx))
  if (clamped < marginPx) {
    return -MAX_AUTOSCROLL_PX_PER_SECOND * ((marginPx - clamped) / marginPx)
  }
  const fromRight = view.widthPx - clamped
  if (fromRight < marginPx) {
    return MAX_AUTOSCROLL_PX_PER_SECOND * ((marginPx - fromRight) / marginPx)
  }
  return 0
}
