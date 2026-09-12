import {
  autoscrollVelocity,
  clipRect,
  pxToUs,
  snapTime,
  trimTo,
  type ClipPlacement,
  type Micros,
  type TimelineViewport,
  type VideoClip,
} from '@pictor-sdk/video-core'

/**
 * What each gesture means, as pure functions of a viewport and a position.
 *
 * The components below are thin: a pan handler works out a pixel and asks this
 * file what that pixel means. Keeping the meaning separate is what makes it
 * testable at all — a trim that inverts on one particular drag, or a tap that
 * selects the clip next to the one you touched, is not something a rendered
 * component test finds, but it is trivial to state here.
 *
 * Everything is pure. Nothing imports React or React Native.
 *
 * @experimental
 */

/** Timeline edges worth snapping to: clip boundaries and zero. @experimental */
export function snapEdges(placements: readonly ClipPlacement[]): Micros[] {
  const edges: Micros[] = [0]
  for (const placement of placements) edges.push(placement.start, placement.end)
  return edges
}

/**
 * Which clip a viewport x falls on, or null between them.
 *
 * Uses the same half-open rule as the rest of the package, so tapping exactly
 * on a seam selects the clip that starts there rather than either at random.
 *
 * @experimental
 */
export function clipAtX(
  placements: readonly ClipPlacement[],
  view: TimelineViewport,
  x: number,
): ClipPlacement | null {
  for (const placement of placements) {
    const rect = clipRect(placement, view)
    if (x >= rect.x && x < rect.x + rect.width) return placement
  }
  return null
}

/** What a scrub or tap at a viewport x means, in timeline time. @experimental */
export function timeAtX(
  view: TimelineViewport,
  x: number,
  options: { edges?: readonly Micros[]; snapThresholdUs?: Micros; durationUs?: Micros } = {},
): Micros {
  const raw = pxToUs(view.scrollPx + x, view)
  const bounded = Math.max(0, options.durationUs === undefined ? raw : Math.min(raw, options.durationUs))
  if (!options.edges || !options.snapThresholdUs) return bounded
  return snapTime(bounded, options.edges, options.snapThresholdUs)
}

/** A trim gesture in progress. @experimental */
export interface TrimDrag {
  clipId: string
  edge: 'left' | 'right'
  /** The clip as it was when the drag began. Every update is against this. */
  origin: VideoClip
  /** Where on the timeline the clip started, so x maps to source time. */
  originStartUs: Micros
}

/**
 * What a trim drag means at a given x.
 *
 * Computed against the clip **as it was when the drag began**, never against
 * the clip as it is now. Applying each frame of a drag to the previous result
 * accumulates: the handle creeps away from the finger, and a drag back does not
 * return to where it started.
 *
 * The result is a `clip/trim` patch, already clamped by
 * `@pictor-sdk/video-core`'s `trimTo` — the four constraints are not restated here.
 *
 * @experimental
 */
export function trimAtX(
  drag: TrimDrag,
  view: TimelineViewport,
  x: number,
  options: { edges?: readonly Micros[]; snapThresholdUs?: Micros } = {},
): { sourceIn?: Micros; sourceOut?: Micros } {
  const timelineTime = timeAtX(view, x, options)
  const speed = drag.origin.speed > 0 ? drag.origin.speed : 1
  // Timeline offset → source offset. A 2x clip moves through its source twice
  // as fast as the finger moves along the timeline, and a trim that ignores
  // that lands at the wrong frame on every speeded clip.
  const offsetUs = Math.round((timelineTime - drag.originStartUs) * speed)
  const sourceTimeUs = drag.origin.sourceIn + offsetUs
  return trimTo(drag.origin, drag.edge, sourceTimeUs)
}

/**
 * Where a dragged clip should be dropped, as a target index.
 *
 * Measured against the **other** clips' midpoints, with the dragged clip's own
 * slot excluded: comparing against a list that still contains the clip being
 * moved makes it fight for its own position and flicker between two indices at
 * the boundary.
 *
 * @experimental
 */
export function reorderTargetIndex(
  placements: readonly ClipPlacement[],
  view: TimelineViewport,
  draggedId: string,
  x: number,
): number {
  const others = placements.filter((p) => p.clip.id !== draggedId)
  let index = 0
  for (const placement of others) {
    const rect = clipRect(placement, view)
    if (x < rect.x + rect.width / 2) break
    index += 1
  }
  return index
}

/** How fast to scroll while a drag sits near an edge. @experimental */
export function dragAutoscroll(
  view: TimelineViewport,
  x: number,
  marginPx = 48,
): number {
  return autoscrollVelocity(x, view, marginPx)
}

/**
 * Advance a scroll offset by a velocity over a frame.
 *
 * Bounded at both ends: never before zero, never past the end of the content
 * plus one viewport, so autoscroll cannot carry the strip into empty space it
 * can never come back from.
 *
 * @experimental
 */
export function applyAutoscroll(
  view: TimelineViewport,
  velocityPxPerSecond: number,
  deltaSeconds: number,
  contentWidthPx: number,
): number {
  const next = view.scrollPx + velocityPxPerSecond * deltaSeconds
  const max = Math.max(0, contentWidthPx - view.widthPx)
  return Math.max(0, Math.min(next, max))
}
