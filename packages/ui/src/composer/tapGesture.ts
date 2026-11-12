/**
 * Whether a press moved far enough to be a drag.
 *
 * Pressable can report a press after a short move, and the composer's backdrop
 * is exactly where a person drags the canvas. The decision is measured from the
 * press event itself — not from a flag set by `onPressOut` — because Android can
 * deliver the release before the press callback runs.
 *
 * @experimental
 */

export interface Point {
  x: number
  y: number
}

/** Movement at or below this many dp is still a tap. */
export const TAP_SLOP = 8

export function pressMoved(start: Point | null, end: Point | null, slop = TAP_SLOP): boolean {
  if (!start || !end) return false
  if (
    !Number.isFinite(start.x) ||
    !Number.isFinite(start.y) ||
    !Number.isFinite(end.x) ||
    !Number.isFinite(end.y)
  ) {
    return false
  }
  return Math.hypot(end.x - start.x, end.y - start.y) > Math.max(0, slop)
}
