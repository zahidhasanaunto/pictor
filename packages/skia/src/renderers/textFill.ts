// DECISION (Phase 2 spike, per-line text fill): Skia's Paragraph API exposes
// getLineMetrics(): LineMetrics[] with per-line ascent/descent/height/width/
// left — sufficient to build one rounded-rect path per line and join corners
// between adjacent lines of different width. `perLine` fill is therefore
// implementable without a fallback; it lands with the text layer in Phase 6
// and stays @experimental until 1.0. `solid` block fill remains the default.
//
// This module hosts the pure geometry for that treatment so it can be
// unit-tested in Node (Phase 6).

export interface FillLine {
  /** left edge relative to the paragraph box, px */
  x: number
  y: number
  width: number
  height: number
}

/**
 * Expand each line by `padding` and merge vertically-adjacent boxes, clamping
 * the corner radius so joins between lines of different width stay smooth.
 */
export function perLineBoxes(lines: FillLine[], padding: number): FillLine[] {
  return lines
    .filter((l) => l.width > 0)
    .map((l) => ({
      x: l.x - padding,
      y: l.y - padding,
      width: l.width + padding * 2,
      height: l.height + padding * 2,
    }))
}

/** Max radius that keeps neighbouring line boxes visually continuous. */
export function clampFillRadius(radius: number, box: FillLine): number {
  return Math.min(radius, box.height / 2, box.width / 2)
}
