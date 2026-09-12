import { clampMicros, MICROS_PER_SECOND, type Micros } from './time'
import { clipDuration, MIN_CLIP_MICROS, type ClipPlacement } from './timeline'
import { type VideoClip } from './types'

/**
 * Where things are on a timeline strip, in pixels.
 *
 * Every one of these is a pure function of a viewport and a time. That is the
 * point: a timeline's arithmetic is small, wrong in ways that are invisible
 * until a gesture feels off, and impossible to test through a rendered
 * component. Trim clamping, pinch focus and autoscroll are all here rather than
 * in a gesture handler, so `@pictor-sdk/video-ui` composes them and does not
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

// ─────────────────────────────────────────────────────────────
// The centred-playhead model
// ─────────────────────────────────────────────────────────────

/**
 * A timeline where the playhead is fixed and the track moves beneath it.
 *
 * The functions above describe the other arrangement: a stationary track with a
 * playhead travelling across it, where `scrollPx` is an independent value the
 * user sets by scrolling. A reels-style timeline inverts that. The playhead sits
 * at the horizontal centre and never moves, the track scrolls under it, and
 * **`scrollPx` stops being independent** — it becomes a function of the playhead
 * time, because the two cannot disagree without the playhead drifting off centre.
 *
 * Three consequences, and each is arithmetic rather than styling:
 *
 * - The track needs **half a viewport of padding at each end**, or the first and
 *   last frames can never reach the centre.
 * - Scrubbing is a scroll, so a pan maps to time with the **opposite sign**:
 *   dragging the track to the right moves *backwards*.
 * - Every position derives from one number, so there is no second value to keep
 *   in step and nothing to drift.
 */

/**
 * The scroll offset that puts `timeUs` under the centre playhead.
 *
 * With the leading pad included the arithmetic collapses to the time's own
 * pixel offset: content x is `width/2 + usToPx(t)`, the playhead is at
 * `width/2`, and the difference is `usToPx(t)`.
 */
export function centeredScrollPx(timeUs: Micros, view: TimelineViewport): number {
  return usToPx(timeUs, view)
}

/** The playhead's x. Constant by construction — that is the whole point. */
export function centeredPlayheadX(view: TimelineViewport): number {
  return view.widthPx / 2
}

/** Total scrollable width: the content plus half a viewport at each end. */
export function centeredContentWidthPx(
  durationUs: Micros,
  view: TimelineViewport,
): number {
  return usToPx(durationUs, view) + view.widthPx
}

/** Where a clip sits on screen, with the leading pad accounted for. */
export function centeredClipRect(
  placement: ClipPlacement,
  view: TimelineViewport,
): Span {
  return {
    x: view.widthPx / 2 + usToPx(placement.start, view) - view.scrollPx,
    width: usToPx(clipDuration(placement.clip), view),
  }
}

/**
 * What a pan gesture means, in time.
 *
 * `deltaPx` is the finger's movement: positive is rightwards. Dragging the track
 * right pulls earlier content under the playhead, so time decreases — the
 * opposite sign to the travelling-playhead model, and the thing most likely to
 * be got backwards.
 *
 * Clamped to the timeline, so a fling past either end settles at the end rather
 * than scrolling into the padding.
 */
export function panToTime(
  startTimeUs: Micros,
  deltaPx: number,
  view: TimelineViewport,
  durationUs: Micros,
): Micros {
  return clampMicros(startTimeUs - pxToUs(deltaPx, view), 0, durationUs)
}

/**
 * Which time is under a viewport x, in the centred model.
 *
 * Used for hit-testing a tap on the track — the centre maps to the playhead,
 * and offsets either side map to times before and after it.
 */
export function centeredTimeAtX(
  x: number,
  playheadUs: Micros,
  view: TimelineViewport,
  durationUs: Micros,
): Micros {
  const fromCentre = x - view.widthPx / 2
  return clampMicros(playheadUs + pxToUs(fromCentre, view), 0, durationUs)
}

/**
 * A rectangle, in whatever space the caller is working in.
 *
 * Lives here rather than in a renderer package because both the producer of an
 * overlay raster and the consumer of one need it, and neither should have to
 * import the other to say "rectangle".
 *
 * @experimental
 */
export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

/**
 * Grow `visual` outward to whole pixels at `scale`.
 *
 * A visual bound of 0.3 units at scale 2 is 0.6 of a pixel; rounding it to zero
 * clips the outermost row of an antialiased edge, and rounding to nearest can
 * clip one side while padding the other. Snapping outward on all four sides
 * cannot clip, and the offset it introduces is returned rather than discarded —
 * a producer that padded without reporting where it now starts shifts its bitmap
 * by exactly the amount it grew.
 *
 * @experimental
 */
export function snapRasterBounds(visual: Rect, scale: number): Rect {
  const x = Math.floor(visual.x * scale) / scale
  const y = Math.floor(visual.y * scale) / scale
  const right = Math.ceil((visual.x + visual.width) * scale) / scale
  const bottom = Math.ceil((visual.y + visual.height) * scale) / scale
  return { x, y, width: right - x, height: bottom - y }
}
