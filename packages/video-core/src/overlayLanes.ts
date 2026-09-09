import type { Micros } from './time'
import type { AudioItem, VideoOverlay } from './types'

/**
 * Stacking overlapping spans into lanes, deterministically.
 *
 * Used by the text track and the audio track, through one rule — see
 * {@link assignOverlayLanes} and {@link assignAudioLanes}.
 *
 * ## Why lanes, and why not paint order
 *
 * Two overlays on screen at the same instant need two bars a person can tell
 * apart and tap separately. The cheap version draws them at the same height and
 * lets whichever is painted last win the touch — which makes selection depend
 * on array order, and array order is not something the document promises. An
 * overlay moved in the timeline, a project reloaded, an undo: any of those can
 * reorder the array without changing what is drawn, and the bar under a
 * person's finger would silently change identity.
 *
 * So a lane is computed, from the spans alone, by a rule that has one answer.
 *
 * ## The rule
 *
 * Sorted by start, then by the overlay's position in the project, each overlay
 * takes the **lowest-numbered lane whose last occupant has already ended**.
 * Ties are broken by project position, so the result depends only on the
 * document and not on how the array happened to be built.
 *
 * Spans are **half-open**: `[start, start + duration)`. An overlay ending at
 * exactly the microsecond another begins does not overlap it and shares its
 * lane, which is what makes a run of adjacent captions read as one row rather
 * than a staircase.
 *
 * @experimental
 */

/** @experimental */
export interface OverlayLane {
  overlayId: string
  /** 0 is nearest the clip track. */
  lane: number
  startUs: Micros
  /** Exclusive. */
  endUs: Micros
  /** Position in `project.overlays`, which is also paint order. */
  index: number
}

/** The end of an overlay's span, exclusive. @experimental */
export function overlayEndUs(overlay: Pick<VideoOverlay, 'start' | 'duration'>): Micros {
  return (overlay.start + overlay.duration) as Micros
}

/**
 * Do two half-open spans overlap?
 *
 * `[0, 1)` and `[1, 2)` do **not**. The distinction is the whole reason the
 * format stores a duration rather than an inclusive end: an overlay that ends
 * at the microsecond the next begins produces exactly one visible caption at
 * every instant, and a closed-interval test would report a one-microsecond
 * collision at every join.
 *
 * @experimental
 */
export function spansOverlap(
  a: { start: number; duration: number },
  b: { start: number; duration: number },
): boolean {
  return a.start < b.start + b.duration && b.start < a.start + a.duration
}

/**
 * Assign every overlay a lane.
 *
 * Returned in **timeline order** — by start, then project position — which is
 * also the order a screen reader should traverse. Lane is where a bar is drawn;
 * it deliberately does not decide traversal, because a person moving through
 * captions is moving through time, not through rows.
 *
 * @experimental
 */
export function assignOverlayLanes(
  overlays: readonly VideoOverlay[],
  options: { type?: string } = {},
): OverlayLane[] {
  const type = options.type
  const entries: OverlayLane[] = []
  for (let i = 0; i < overlays.length; i += 1) {
    const overlay = overlays[i]!
    if (type !== undefined && overlay.type !== type) continue
    entries.push({
      overlayId: overlay.id,
      lane: 0,
      startUs: overlay.start,
      endUs: overlayEndUs(overlay),
      index: i,
    })
  }

  return placeInLanes(entries)
}

/**
 * The same rule, for the sounds on the audio track.
 *
 * Shared rather than reimplemented. Two music items that overlap need two rows
 * a person can tell apart and tap separately, which is the identical problem —
 * and a second copy of the rule is how one track would start disagreeing with
 * the other about which of two things starting together sits on top.
 *
 * A sound's span comes from its window into the source: it occupies
 * `[start, start + (sourceOut - sourceIn))`.
 *
 * @experimental
 */
export function assignAudioLanes(audio: readonly AudioItem[]): OverlayLane[] {
  const entries: OverlayLane[] = []
  for (let i = 0; i < audio.length; i += 1) {
    const item = audio[i]!
    const length = Math.max(0, item.sourceOut - item.sourceIn)
    entries.push({
      overlayId: item.id,
      lane: 0,
      startUs: item.start,
      endUs: (item.start + length) as Micros,
      index: i,
    })
  }
  return placeInLanes(entries)
}

/**
 * Sort, then fill the lowest free lane.
 *
 * Sorted by start and then by project position — never by the array's own order
 * alone, because two spans starting together must land the same way however the
 * array happened to be built.
 */
function placeInLanes(entries: OverlayLane[]): OverlayLane[] {
  entries.sort((a, b) => (a.startUs === b.startUs ? a.index - b.index : a.startUs - b.startUs))

  /** The end of the last span placed in each lane. */
  const laneEnds: number[] = []
  for (const entry of entries) {
    let lane = 0
    // Half-open: a lane whose occupant ends exactly now is free now.
    while (lane < laneEnds.length && laneEnds[lane]! > entry.startUs) lane += 1
    entry.lane = lane
    laneEnds[lane] = entry.endUs
  }

  return entries
}

/** How many lanes a set of overlays needs. @experimental */
export function overlayLaneCount(lanes: readonly OverlayLane[]): number {
  let max = -1
  for (const l of lanes) if (l.lane > max) max = l.lane
  return max + 1
}

/**
 * Is this instant inside the span?
 *
 * Entry inclusive, exit exclusive — the same rule the resolver applies when it
 * decides which overlays are on screen, so a bar highlights at exactly the
 * instants its overlay is drawn.
 *
 * @experimental
 */
export function spanContains(
  span: { startUs: number; endUs: number },
  timeUs: number,
): boolean {
  return timeUs >= span.startUs && timeUs < span.endUs
}
