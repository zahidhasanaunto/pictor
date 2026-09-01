/**
 * Where a reorder drag is pointing, in a coordinate space that does not move.
 *
 * The original implementation asked the pressed card where the finger was:
 *
 * ```js
 * session.moveTo(slotFor(event.nativeEvent.locationX - cardWidth / 2, index))
 * ```
 *
 * Both operands are wrong, and they are wrong in the same way.
 *
 * - `locationX` is measured **inside the card being dragged**, and a live reorder
 *   slides that card to a new slot on the way. The origin therefore travels with
 *   the very thing being measured, so a finger that has not moved reports a
 *   changing position and a finger that has moved reports the wrong amount.
 * - `index` is the card's **current** index, which the same reorder also changes.
 *   Feeding it back in makes each move's result an input to the next one.
 *
 * Measured on a Pixel 7: dragging the unique 17.949 s card four slot-pitches to
 * the *left* moved it one slot to the **right**. A real finger meets identical
 * logic — this was never an artefact of injected input.
 *
 * The fix is the one already made for the timeline track, applied here:
 * {@link canonicalRowX} against a fixed origin measured once, plus an anchor
 * captured once at pick-up. See `canonicalViewportX` in `useTimelineGestures`
 * for the same correction in the other direction — there `event.x` read 0 for
 * every touch, here the origin drifted; both are cured by deriving a local
 * coordinate from a reliable absolute one and a measured origin.
 *
 * Pure arithmetic in its own module, so every ordering can be tested in Node —
 * including drags no one can perform by hand repeatably.
 *
 * @experimental
 */

/** The fixed geometry of the reorder row. @experimental */
export interface ReorderRowMetrics {
  /** Uniform card width in dp. */
  cardWidth: number
  /** Gap between cards in dp. */
  cardGap: number
  /** How many cards the row holds. */
  count: number
}

/**
 * What was true at pick-up, and stays true for the whole drag.
 *
 * Every field is captured once. Nothing here is recomputed from the live
 * project, which is exactly what went wrong before.
 *
 * @experimental
 */
export interface ReorderDragAnchor {
  /** The clip being dragged, by id — not by index, which moves. */
  clipId: string
  /** Its index when the drag began. Never updated as the order changes. */
  fromIndex: number
  /**
   * Where in the card the finger landed, as a distance from that card's centre
   * in row coordinates.
   *
   * Grabbing a card near its edge should not teleport it: the card follows the
   * finger with the same offset it was picked up by, which is what makes the
   * drop land where it looks like it will.
   */
  grabOffset: number
}

/** Slot pitch: one card plus one gap. @experimental */
export function slotPitch(metrics: ReorderRowMetrics): number {
  return metrics.cardWidth + metrics.cardGap
}

/**
 * A pointer's x in the row's own space.
 *
 * `absoluteX` is the window coordinate the platform reports reliably;
 * `rowOriginX` is the row's measured left edge in that same window space. Both
 * are React Native dp — physical pixels never enter, because mixing the two
 * yields a plausible number that is wrong by the display density.
 *
 * @experimental
 */
export function canonicalRowX(absoluteX: number, rowOriginX: number): number {
  return absoluteX - rowOriginX
}

/** The centre of slot `index`, in row coordinates. @experimental */
export function slotCentre(index: number, metrics: ReorderRowMetrics): number {
  return index * slotPitch(metrics) + metrics.cardWidth / 2
}

/**
 * Capture the anchor at pick-up.
 *
 * `pointerRowX` must already be canonical — see {@link canonicalRowX}.
 *
 * @experimental
 */
export function anchorAt(
  clipId: string,
  fromIndex: number,
  pointerRowX: number,
  metrics: ReorderRowMetrics,
): ReorderDragAnchor {
  return {
    clipId,
    fromIndex,
    grabOffset: pointerRowX - slotCentre(fromIndex, metrics),
  }
}

/**
 * Where the dragged card's centre now sits, in row coordinates.
 *
 * The finger carries the card by the offset it was grabbed with, so this is the
 * pointer position minus that offset — not the pointer position itself.
 *
 * @experimental
 */
export function draggedCardCentre(anchor: ReorderDragAnchor, pointerRowX: number): number {
  return pointerRowX - anchor.grabOffset
}

/**
 * The card a touch landed on, or null if it landed in a gap.
 *
 * Needed because the row, not the card, owns the gesture: `Pressable` ends a
 * press the moment the finger leaves its press rect, which on a drag is almost
 * immediately, so the card cannot be the thing that decides when a drag starts
 * and stops. The row therefore has to work out for itself which card was picked
 * up, from the same geometry everything else uses.
 *
 * @experimental
 */
export function cardUnderRowX(rowX: number, metrics: ReorderRowMetrics): number | null {
  if (rowX < 0) return null
  const pitch = slotPitch(metrics)
  const index = Math.floor(rowX / pitch)
  if (index < 0 || index >= metrics.count) return null
  // Inside the card, not the gap that follows it.
  return rowX - index * pitch <= metrics.cardWidth ? index : null
}

/**
 * The slot a drag is currently over.
 *
 * Nearest slot centre to the dragged card's centre, clamped to the row. Derived
 * only from the anchor and the current pointer, so applying moves live cannot
 * feed back into the answer: call it every frame and the same finger position
 * always yields the same slot, whatever the project has been reordered to in
 * between.
 *
 * @experimental
 */
export function targetSlot(
  anchor: ReorderDragAnchor,
  pointerRowX: number,
  metrics: ReorderRowMetrics,
): number {
  const centre = draggedCardCentre(anchor, pointerRowX)
  const slot = Math.round((centre - metrics.cardWidth / 2) / slotPitch(metrics))
  return Math.max(0, Math.min(metrics.count - 1, slot))
}
