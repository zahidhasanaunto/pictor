/**
 * Decoding a `SurfaceTexture` transform matrix.
 *
 * `SurfaceTexture.getTransformMatrix` returns a **column-major 4×4** that maps a
 * destination coordinate to the texture coordinate to sample:
 *
 * ```
 * U = m[0]·u + m[4]·v + m[12]
 * V = m[1]·u + m[5]·v + m[13]
 * ```
 *
 * Two things about it are easy to get wrong, and both were:
 *
 * **The rotation is not on the diagonal.** For a quarter turn `m[0]` and `m[5]`
 * are *zero* and the coefficients live in `m[1]` and `m[4]`. Reading only the
 * diagonal — and guarding the zeros with `|| 1` — turns a rotated source into an
 * unrotated one stretched to the wrong aspect, silently. A zero coefficient is a
 * fact about the matrix, never a value to substitute.
 *
 * **The matrix carries GL's bottom-left origin.** An unrotated clip measures
 * `V = c·(1 − v)`: a vertical flip. Skia samples top-left and already accounts
 * for it, which is why unrotated video has always looked right. So the flip is
 * removed here before the rotation is read, and never applied to the geometry —
 * applying it again is a second flip, and a mirrored picture.
 *
 * Measured on a Pixel 7, `c2.exynos.h264.decoder`, 1920×1080 H.264:
 *
 * | source | m[0] | m[1] | m[4] | m[5] | m[12] | m[13] |
 * | --- | --- | --- | --- | --- | --- | --- |
 * | 0° | 1.00 | 0.00 | 0.00 | −0.99 | 0.00 | 0.99 |
 * | 90° | 0.00 | 0.99 | 1.00 | 0.00 | 0.00 | 0.00 |
 *
 * The 0.99 is codec alignment: 1080 rows of a 1088-row buffer.
 *
 * @experimental
 */

/** Indices into the column-major 4×4, named so the arithmetic reads. */
const A = 0 // u → U
const B = 1 // u → V
const C = 4 // v → U
const D = 5 // v → V
const E = 12 // U translation
const F = 13 // V translation

/** A destination corner, in normalised units. @experimental */
export interface Corner {
  u: number
  v: number
}

/** The four destination corners, clockwise from top-left. @experimental */
export const DESTINATION_CORNERS: readonly Corner[] = [
  { u: 0, v: 0 },
  { u: 1, v: 0 },
  { u: 1, v: 1 },
  { u: 0, v: 1 },
]

/**
 * Where a destination corner samples from, with GL's flip already removed.
 *
 * Both spaces are top-left after this: `(0,0)` is the texture's top-left. That
 * is what makes the result comparable against what a person sees on screen.
 *
 * @experimental
 */
export function mapCorner(matrix: readonly number[], corner: Corner): Corner {
  'worklet'
  // v is flipped before the matrix is applied, which cancels the bottom-left
  // origin the matrix was built for.
  const v = 1 - corner.v
  return {
    u: (matrix[A] ?? 1) * corner.u + (matrix[C] ?? 0) * v + (matrix[E] ?? 0),
    v: (matrix[B] ?? 0) * corner.u + (matrix[D] ?? 1) * v + (matrix[F] ?? 0),
  }
}

/** All four, in the order of {@link DESTINATION_CORNERS}. @experimental */
export function mapCorners(matrix: readonly number[]): Corner[] {
  'worklet'
  // The corners are written out rather than mapped over a module constant: a
  // worklet's closure captures values, and a shared array reached from the UI
  // runtime is one more thing that has to survive serialization to no benefit.
  return [
    mapCorner(matrix, { u: 0, v: 0 }),
    mapCorner(matrix, { u: 1, v: 0 }),
    mapCorner(matrix, { u: 1, v: 1 }),
    mapCorner(matrix, { u: 0, v: 1 }),
  ]
}

/** What a matrix means, once decoded. @experimental */
export interface TextureMapping {
  /**
   * Quarter turns **clockwise** the texture must be rotated to face the viewer.
   *
   * 0, 1, 2 or 3. Discrete because `SurfaceTexture` only ever produces these —
   * decoders emit orientation as multiples of 90°, never an arbitrary angle.
   */
  quarterTurns: 0 | 1 | 2 | 3
  /** Visible fraction of the texture along its own width and height. */
  cropWidth: number
  cropHeight: number
  /** Top-left of the visible region, in texture units. */
  offsetU: number
  offsetV: number
  /** True when the mapping also mirrors. Real sources should not. */
  mirrored: boolean
}

/**
 * Is this a usable transform matrix at all?
 *
 * Guards the *absence* of a matrix, not a zero inside one: an all-zero or
 * non-finite matrix means nothing was ever latched, and the caller should draw
 * the identity rather than a collapsed quad.
 *
 * @experimental
 */
export function isUsableMatrix(matrix: readonly number[] | undefined): boolean {
  'worklet'
  if (!matrix || matrix.length < 16) return false
  for (const value of matrix) if (!Number.isFinite(value)) return false
  // A quarter turn zeroes the diagonal and a straight-through zeroes the
  // off-diagonal, so a matrix is only degenerate when *both* pairs vanish.
  const diagonal = Math.abs(matrix[A] ?? 0) + Math.abs(matrix[D] ?? 0)
  const offDiagonal = Math.abs(matrix[B] ?? 0) + Math.abs(matrix[C] ?? 0)
  return diagonal + offDiagonal > 1e-6
}

/**
 * Decode a matrix into rotation, crop and offset.
 *
 * Returns null when the matrix is absent or degenerate — never a fabricated
 * identity, so a caller can tell "no frame yet" from "no rotation".
 *
 * @experimental
 */
export function decodeTextureMatrix(
  matrix: readonly number[] | undefined,
): TextureMapping | null {
  'worklet'
  if (!isUsableMatrix(matrix)) return null
  const m = matrix as readonly number[]

  // The flip-corrected linear part. `mapCorner` folds the flip into v, which
  // negates the v column and moves it into the translation.
  const a = m[A] ?? 0
  const b = m[B] ?? 0
  const c = -(m[C] ?? 0)
  const d = -(m[D] ?? 0)

  const axisAligned = Math.abs(a) + Math.abs(d) > Math.abs(b) + Math.abs(c)

  let quarterTurns: 0 | 1 | 2 | 3
  if (axisAligned) {
    quarterTurns = a >= 0 ? 0 : 2
  } else {
    // u drives V and v drives U. Which way round decides the direction.
    quarterTurns = b >= 0 ? 1 : 3
  }

  // The crop is the magnitude of whichever coefficient carries each axis.
  const cropWidth = axisAligned ? Math.abs(a) : Math.abs(c)
  const cropHeight = axisAligned ? Math.abs(d) : Math.abs(b)

  const corners = mapCorners(m)
  let offsetU = corners[0]!.u
  let offsetV = corners[0]!.v
  for (const corner of corners) {
    offsetU = Math.min(offsetU, corner.u)
    offsetV = Math.min(offsetV, corner.v)
  }

  // A genuine rotation preserves orientation; a mirror reverses it. Signed area
  // of the mapped quad says which, without trusting any single coefficient.
  const [p0, p1, , p3] = corners
  const cross =
    (p1!.u - p0!.u) * (p3!.v - p0!.v) - (p1!.v - p0!.v) * (p3!.u - p0!.u)

  return {
    quarterTurns,
    cropWidth,
    cropHeight,
    // Negative zero is a surprising thing to hand a renderer.
    offsetU: offsetU === 0 ? 0 : offsetU,
    offsetV: offsetV === 0 ? 0 : offsetV,
    mirrored: cross < 0,
  }
}

/**
 * A Skia transform list, applied in array order as `T · R · S`.
 *
 * @experimental
 */
export type TextureTransformList = (
  | { translateX: number }
  | { translateY: number }
  | { rotate: number }
  | { scaleX: number }
  | { scaleY: number }
)[]

/** A quarter turn in radians, clockwise on a y-down canvas. */
const QUARTER = Math.PI / 2

/**
 * The geometry transform that makes a destination rect show the texture right.
 *
 * Derived rather than guessed: Skia samples the image at `p / size`, so to have
 * it sample at `N(p / size)` the geometry must carry `S · N⁻¹ · S⁻¹`, where `N`
 * is the flip-corrected mapping and `S` scales normalised units to the
 * destination. Each rotation is that inverse written out, which is why the
 * scales swap `dw` and `dh` on a quarter turn — the destination's width is
 * spanned by the texture's height.
 *
 * At `quarterTurns: 0` this reduces to the crop-and-offset transform that
 * shipped before, so unrotated video is unchanged.
 *
 * @experimental
 */
export function textureTransformFor(
  mapping: TextureMapping,
  displayWidth: number,
  displayHeight: number,
): TextureTransformList {
  'worklet'
  const { cropWidth: cw, cropHeight: ch, offsetU: ou, offsetV: ov } = mapping
  const dw = displayWidth
  const dh = displayHeight
  // A zero crop would divide by zero; it means no visible region at all, which
  // is not something any decoder produces. Guarded, not silently substituted.
  if (!(cw > 0) || !(ch > 0)) return []

  switch (mapping.quarterTurns) {
    case 1:
      return [
        { translateX: -(dw * ov) / ch },
        { translateY: dh * (1 + ou / cw) },
        { rotate: -QUARTER },
        { scaleX: dh / (dw * cw) },
        { scaleY: dw / (dh * ch) },
      ]
    case 2:
      return [
        { translateX: dw * (1 + ou / cw) },
        { translateY: dh * (1 + ov / ch) },
        { rotate: Math.PI },
        { scaleX: 1 / cw },
        { scaleY: 1 / ch },
      ]
    case 3:
      return [
        { translateX: dw * (1 + ov / ch) },
        { translateY: -(dh * ou) / cw },
        { rotate: QUARTER },
        { scaleX: dh / (dw * cw) },
        { scaleY: dw / (dh * ch) },
      ]
    default:
      return [
        { translateX: -(dw * ou) / cw },
        { translateY: -(dh * ov) / ch },
        { scaleX: 1 / cw },
        { scaleY: 1 / ch },
      ]
  }
}
