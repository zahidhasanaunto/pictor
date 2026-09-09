import type { TextBarRect } from './textTrackGeometry'

/**
 * What a touch on the text track is asking for.
 *
 * ## One decision, at touch-down
 *
 * The clip track resolves scrub-or-trim once when a finger lands and then
 * commits to it. The same arrangement is used here for the same reasons: a
 * gesture that re-decided mid-drag would change what it was doing under a
 * moving finger, and one detector deciding for the whole track keeps the cost
 * independent of how many overlays exist.
 *
 * A detector per bar would be the obvious alternative and it scales with the
 * project — the shape the clip track's O(1) refactor removed.
 *
 * @experimental
 */

/** How close to an edge counts as grabbing it. @experimental */
export const TEXT_EDGE_GRAB = 18

/** @experimental */
export type TextTrackIntent =
  | { kind: 'none' }
  | { kind: 'move'; overlayId: string }
  | { kind: 'trim'; overlayId: string; edge: 'start' | 'end' }

/**
 * Which bar a touch landed on, and whether it grabbed an edge.
 *
 * `x` and `y` are in the track's **content** space — the same space the bars
 * are laid out in — so the caller subtracts the track's scroll before asking.
 * Doing it the other way round would make this function need to know about the
 * playhead, which is exactly the coupling the parent transform exists to avoid.
 *
 * Bars are tested from the **topmost lane down**, so a bar drawn over another
 * takes the touch. Within a lane they cannot overlap, so there is no ambiguity
 * left to resolve by array order.
 *
 * @experimental
 */
export function textTrackIntentAt(
  bars: readonly TextBarRect[],
  x: number,
  y: number,
  laneHeight: number,
  options: { edgeGrab?: number; selectedId?: string | null } = {},
): TextTrackIntent {
  'worklet'
  const grab = options.edgeGrab ?? TEXT_EDGE_GRAB
  const lane = Math.floor(y / laneHeight)
  if (!(lane >= 0)) return { kind: 'none' }

  let hit: TextBarRect | null = null
  for (let i = 0; i < bars.length; i += 1) {
    const bar = bars[i]!
    if (bar.lane !== lane) continue
    if (x < bar.x || x > bar.x + bar.width) continue
    hit = bar
    break
  }
  if (hit === null) return { kind: 'none' }

  /*
    Edges only on the bar that is already selected.

    An unselected bar's whole width selects it — otherwise a first touch near an
    edge would start trimming something the person had not chosen yet, which is
    an edit they never asked for. Selecting first and trimming second is one
    more tap and no surprises.
  */
  if (options.selectedId === hit.overlayId) {
    // A narrow bar cannot give half its width to each handle, or its middle
    // would vanish and it could never be moved.
    const edge = Math.min(grab, hit.width / 3)
    if (x <= hit.x + edge) return { kind: 'trim', overlayId: hit.overlayId, edge: 'start' }
    if (x >= hit.x + hit.width - edge) return { kind: 'trim', overlayId: hit.overlayId, edge: 'end' }
  }
  return { kind: 'move', overlayId: hit.overlayId }
}
