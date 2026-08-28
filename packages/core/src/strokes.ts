/**
 * Pure stroke math for the draw layer: Catmull-Rom smoothing (rendered as
 * cubic Béziers by the renderer) and point-to-stroke distance for
 * hit-testing. Coordinates are normalized document space.
 */

export interface StrokePoint {
  x: number
  y: number
  pressure?: number
}

/** One cubic piece of a smoothed stroke: two endpoints and two controls. */
export interface CubicSegment {
  p0: StrokePoint
  c1: StrokePoint
  c2: StrokePoint
  p1: StrokePoint
}

/**
 * Centripetal-flavoured Catmull-Rom → cubic Bézier conversion. The curve
 * passes through every input point; `tension` 0 gives straight lines,
 * 1 the classic Catmull-Rom.
 */
export function smoothStroke(points: StrokePoint[], tension = 1): CubicSegment[] {
  if (points.length < 2) return []
  const segments: CubicSegment[] = []
  const pt = (i: number) => points[Math.min(points.length - 1, Math.max(0, i))]!
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = pt(i - 1)
    const p1 = pt(i)
    const p2 = pt(i + 1)
    const p3 = pt(i + 2)
    const k = tension / 6
    segments.push({
      p0: p1,
      c1: { x: p1.x + (p2.x - p0.x) * k, y: p1.y + (p2.y - p0.y) * k },
      c2: { x: p2.x - (p3.x - p1.x) * k, y: p2.y - (p3.y - p1.y) * k },
      p1: p2,
    })
  }
  return segments
}

/** Distance from `point` to the polyline through `points`. */
export function distanceToStroke(
  points: StrokePoint[],
  point: { x: number; y: number },
): number {
  if (points.length === 0) return Infinity
  if (points.length === 1) {
    return Math.hypot(point.x - points[0]!.x, point.y - points[0]!.y)
  }
  let min = Infinity
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i]!
    const b = points[i + 1]!
    const abx = b.x - a.x
    const aby = b.y - a.y
    const lenSq = abx * abx + aby * aby
    let t = 0
    if (lenSq > 0) {
      t = ((point.x - a.x) * abx + (point.y - a.y) * aby) / lenSq
      t = Math.max(0, Math.min(1, t))
    }
    const dx = point.x - (a.x + abx * t)
    const dy = point.y - (a.y + aby * t)
    const d = Math.hypot(dx, dy)
    if (d < min) min = d
  }
  return min
}
