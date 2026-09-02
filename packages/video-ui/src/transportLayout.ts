import type { Rect } from './editorLayout'

/**
 * Where the transport's controls go, as arithmetic.
 *
 * Measured on the reference, in the row's own coordinates (the row itself sits
 * at y 544 and is 56 dp tall):
 *
 * | | dp `x,y` | dp `w × h` |
 * | --- | --- | --- |
 * | Play | 0,544 | 56 × 56 |
 * | Time readout | ~206,544 | centred |
 * | Undo | 333,556 | 32 × 32 |
 * | Redo | 371,556 | 32 × 32 |
 *
 * Two things fall out of those numbers rather than being chosen.
 *
 * **Play is flush left and fills the row's height.** Not inset, not padded: its
 * box is the row's height, which is what makes it the anchor everything else is
 * read against.
 *
 * **The readout is centred on the row, not between its neighbours.** 206 is the
 * row's centre (411/2 = 205.5), and Play at 56 wide with the history pair on the
 * right is nowhere near symmetric — so a readout laid out *between* them would
 * sit left of centre, and would drift every time the text changed width.
 * `0:02 / 0:07` and `0:28.810 / 0:58.395` are different lengths; a centred
 * element must not move when the number does.
 *
 * That is also why this returns absolute rects rather than flex rules. A row of
 * flex children re-solves its layout when any child's content changes, so a
 * longer readout nudges Undo and Redo — and the control under the finger moves
 * between the glance and the tap.
 *
 * Pure, so every viewport can be checked in Node.
 *
 * @experimental
 */

/** @experimental */
export interface TransportMetrics {
  /** Play/pause. Measured 56 × 56, flush left. */
  playSize: number
  /** Undo and redo. Measured 32 × 32. */
  historySize: number
  /** Undo's left edge to redo's left edge. Measured 371 − 333. */
  historyPitch: number
  /** Redo's right edge to the row's right edge. Measured 411 − (371 + 32). */
  historyInset: number
  /** Undo/redo's top, from the row's top. Measured 556 − 544. */
  historyTop: number
  /**
   * The smallest touch target the row will offer.
   *
   * The history icons are 32 dp as measured, which is below the 44 dp a finger
   * needs. They keep their measured *size* and gain hit area around it — see
   * {@link TransportLayout.historyHitSlop}. Shrinking the visual to fit the
   * target, or leaving a 32 dp target, are both worse than the padding.
   */
  minTouchTarget: number
}

/** Measured on the reference. @experimental */
export const TRANSPORT: TransportMetrics = {
  playSize: 56,
  historySize: 32,
  historyPitch: 38,
  historyInset: 8,
  historyTop: 12,
  minTouchTarget: 44,
}

/** @experimental */
export interface TransportLayout {
  play: Rect
  undo: Rect
  redo: Rect
  /**
   * The readout's box: the full row.
   *
   * Given as the whole width with centred text rather than a fitted box, so the
   * text's own length cannot move its centre. It is drawn under the controls and
   * takes no touches.
   */
  readout: Rect
  /**
   * Extra hit area around each history control, per side.
   *
   * Zero when the measured size already meets the minimum.
   */
  historyHitSlop: number
}

/**
 * Lay the transport out for a row.
 *
 * `row` is the rect the shell reserved — `editorLayout(...).transport`. Only its
 * width and height are used; the caller positions the row itself.
 *
 * @experimental
 */
export function transportLayout(
  row: { width: number; height: number },
  metrics: TransportMetrics = TRANSPORT,
): TransportLayout {
  const playSize = Math.min(metrics.playSize, row.height)
  const redoX = row.width - metrics.historyInset - metrics.historySize
  const undoX = redoX - metrics.historyPitch

  return {
    // Flush left, filling the row's height, as measured.
    play: { x: 0, y: 0, width: playSize, height: playSize },
    undo: {
      x: undoX,
      y: metrics.historyTop,
      width: metrics.historySize,
      height: metrics.historySize,
    },
    redo: {
      x: redoX,
      y: metrics.historyTop,
      width: metrics.historySize,
      height: metrics.historySize,
    },
    // Full width: the text centres itself inside, so its length cannot move it.
    readout: { x: 0, y: 0, width: row.width, height: row.height },
    historyHitSlop: Math.max(0, (metrics.minTouchTarget - metrics.historySize) / 2),
  }
}
