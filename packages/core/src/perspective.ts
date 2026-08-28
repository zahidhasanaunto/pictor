import { type Perspective } from './types'

/**
 * Keystone correction, as a homography over the image quad.
 *
 * Pure 3×3 arithmetic so core owns the geometry outright: the renderer draws
 * with the matrix core produced, and hit-testing inverts that same matrix, so
 * the two cannot drift.
 *
 * Everything here was prototyped before the types were fixed (slice 6's spike).
 * Three findings shaped it and are recorded where they apply: the perspective
 * divide must be document-relative or preview and export disagree; the
 * homography never actually degenerates in the usable range, so the limit is a
 * quality choice rather than a numerical one; and one cover calculation over
 * the *composed* transform covers straighten and both axes together.
 *
 * @experimental
 */

/**
 * The correction at `±1`, in degrees.
 *
 * A quality ceiling, not a numerical one — the spike found the quad still
 * well-conditioned at 89°. It is the *cover zoom* that decides: one axis at 15°
 * costs 1.18× and both together 1.30×, and past that the auto-cover eats more
 * of the frame than the correction is worth.
 */
export const MAX_PERSPECTIVE_DEGREES = 15

/**
 * Viewer distance, in document widths.
 *
 * Relative to the document rather than a pixel constant. With a constant, the
 * same correction is stronger at export scale than at preview scale — the
 * spike caught exactly that as a parity failure before any of this shipped.
 */
const VIEWER_DISTANCE = 1.15

/** Row-major 3×3, matching Skia's own `SkMatrix` layout. */
export type Matrix3 = readonly [
  number, number, number,
  number, number, number,
  number, number, number,
]

/**
 * The identity matrix, as a shared instance.
 *
 * Compared by reference elsewhere, which is what makes "no correction" a
 * provable no-op rather than a matrix that happens to be close to identity.
 */
export const IDENTITY_3: Matrix3 = [1, 0, 0, 0, 1, 0, 0, 0, 1]

const clamp = (v: number, lo: number, hi: number) =>
  Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : 0

/** Clamp both axes to -1..1, treating a non-finite value as zero. */
export function normalizePerspective(p: Perspective): Perspective {
  return { vertical: clamp(p.vertical, -1, 1), horizontal: clamp(p.horizontal, -1, 1) }
}

/** Whether the correction does anything. Exactly zero on both axes is off. */
export function needsPerspective(p: Perspective | undefined): boolean {
  if (!p) return false
  const n = normalizePerspective(p)
  return n.vertical !== 0 || n.horizontal !== 0
}

/** Matrix product. `multiply3(a, b)` applies `b` first, then `a`. */
export function multiply3(a: Matrix3, b: Matrix3): Matrix3 {
  const o = new Array(9).fill(0)
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      for (let k = 0; k < 3; k++) o[r * 3 + c] += a[r * 3 + k]! * b[k * 3 + c]!
    }
  }
  return o as unknown as Matrix3
}

/** Map a point. Returns `null` behind the viewer, where the divide is meaningless. */
export function mapPoint3(m: Matrix3, x: number, y: number): { x: number; y: number } | null {
  const w = m[6] * x + m[7] * y + m[8]
  if (!Number.isFinite(w) || w <= 0) return null
  return { x: (m[0] * x + m[1] * y + m[2]) / w, y: (m[3] * x + m[4] * y + m[5]) / w }
}

/** The inverse, or `null` if singular. Used by hit-testing. */
export function invert3(m: Matrix3): Matrix3 | null {
  const [a, b, c, d, e, f, g, h, i] = m
  const A = e * i - f * h
  const B = f * g - d * i
  const C = d * h - e * g
  const det = a * A + b * B + c * C
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null
  const inv = [
    A, c * h - b * i, b * f - c * e,
    B, a * i - c * g, c * d - a * f,
    C, b * g - a * h, a * e - b * d,
  ].map((v) => v / det)
  return inv as unknown as Matrix3
}

/**
 * The correction as a homography about the layer centre, in document pixels.
 *
 * Reduced to 3×3 because the image is flat: with `z = 0` the 4×4 rotate-X /
 * rotate-Y plus perspective divide collapses to this, which keeps the maths
 * core can own small enough to invert and test exactly.
 *
 * Returns the identity — bit-exact, not merely close — when both axes are zero.
 */
export function perspectiveMatrix(
  perspective: Perspective | undefined,
  width: number,
): Matrix3 {
  if (!needsPerspective(perspective) || !(width > 0)) return IDENTITY_3
  const n = normalizePerspective(perspective!)
  const toRadians = (Math.PI / 180) * MAX_PERSPECTIVE_DEGREES
  const vertical = n.vertical * toRadians
  const horizontal = n.horizontal * toRadians
  const p = 1 / (VIEWER_DISTANCE * width)

  const cx = Math.cos(vertical)
  const sx = Math.sin(vertical)
  const cy = Math.cos(horizontal)
  const sy = Math.sin(horizontal)
  const rotateX: Matrix3 = [1, 0, 0, 0, cx, 0, 0, -p * sx, 1]
  const rotateY: Matrix3 = [cy, 0, 0, 0, 1, 0, p * sy, 0, 1]
  return multiply3(rotateX, rotateY)
}

/** A rotation about the origin, for composing straighten into the same family. */
export function rotationMatrix(radians: number): Matrix3 {
  if (!Number.isFinite(radians) || radians === 0) return IDENTITY_3
  const c = Math.cos(radians)
  const s = Math.sin(radians)
  return [c, -s, 0, s, c, 0, 0, 0, 1]
}

/** A uniform scale about the origin. */
export function scaleMatrix(s: number): Matrix3 {
  return [s, 0, 0, 0, s, 0, 0, 0, 1]
}

/** The transformed image corners, about the centre, or `null` if any fell behind the viewer. */
export function transformedQuad(
  m: Matrix3,
  width: number,
  height: number,
): Array<{ x: number; y: number }> | null {
  const corners: Array<[number, number]> = [
    [-width / 2, -height / 2],
    [width / 2, -height / 2],
    [width / 2, height / 2],
    [-width / 2, height / 2],
  ]
  const out: Array<{ x: number; y: number }> = []
  for (const [x, y] of corners) {
    const p = mapPoint3(m, x, y)
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return null
    out.push(p)
  }
  return out
}

/** Where the ray from the centre through `dir` leaves a convex polygon. */
function exitDistance(poly: Array<{ x: number; y: number }>, dx: number, dy: number): number {
  let best = Infinity
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!
    const b = poly[(i + 1) % poly.length]!
    const ex = b.x - a.x
    const ey = b.y - a.y
    const den = dx * ey - dy * ex
    if (Math.abs(den) < 1e-12) continue
    const t = (a.x * ey - a.y * ex) / den
    const u = (a.x * dy - a.y * dx) / den
    if (t > 0 && u >= -1e-9 && u <= 1 + 1e-9) best = Math.min(best, t)
  }
  return best
}

/**
 * The single scale that makes the transformed image cover the document.
 *
 * **One** calculation over the composed transform — straighten and both
 * perspective axes together — rather than multiplying separate zooms. The
 * research pass supported this: the reference drives all three from one
 * control, and measuring its output found no background exposed at maximum
 * correction.
 *
 * Returns exactly 1 for the identity, so an untouched image is provably
 * untouched rather than scaled by 1.0000000000000002.
 */
export function coverScale(m: Matrix3, width: number, height: number): number {
  if (m === IDENTITY_3) return 1
  const quad = transformedQuad(m, width, height)
  if (!quad) return 1
  let need = 1
  const corners: Array<[number, number]> = [
    [-width / 2, -height / 2],
    [width / 2, -height / 2],
    [width / 2, height / 2],
    [-width / 2, height / 2],
  ]
  for (const [x, y] of corners) {
    const len = Math.hypot(x, y)
    if (len === 0) continue
    const exit = exitDistance(quad, x / len, y / len)
    if (!Number.isFinite(exit) || exit <= 0) return need
    need = Math.max(need, len / exit)
  }
  return need
}

/**
 * The whole geometric family as one matrix: straighten, both perspective axes,
 * and the cover zoom that keeps the frame full.
 *
 * Bit-exactly the identity when nothing is set, which is what makes "zero is an
 * exact no-op" a property rather than a hope.
 */
export function geometryMatrix(
  perspective: Perspective | undefined,
  straighten: number | undefined,
  width: number,
  height: number,
): Matrix3 {
  const rotation = rotationMatrix(straighten ?? 0)
  const keystone = perspectiveMatrix(perspective, width)
  if (rotation === IDENTITY_3 && keystone === IDENTITY_3) return IDENTITY_3
  const composed = multiply3(rotation, keystone)
  const scale = coverScale(composed, width, height)
  return scale === 1 ? composed : multiply3(scaleMatrix(scale), composed)
}

/**
 * The patch that sets or clears the correction.
 *
 * `undefined` deletes the key, so a cleared correction leaves nothing
 * serialized rather than a pair of zeroes.
 */
export function perspectivePatch(p: Perspective | undefined): {
  perspective: Perspective | undefined
} {
  if (!p || !needsPerspective(p)) return { perspective: undefined }
  return { perspective: normalizePerspective(p) }
}
