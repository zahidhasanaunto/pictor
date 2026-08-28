import { type TiltShift } from './types'

/**
 * Selective focus — sharp inside a region, blurred outside it.
 *
 * Pure, so core owns the geometry and the renderer only supplies pixels. The
 * research pass measured three properties on the reference implementation that
 * this has to reproduce: the focus centre is **untouched**, sharpness falls
 * **monotonically** outward, and the default focus is the image centre.
 *
 * @experimental
 */

/** Modes, in the order a control should offer them. */
export const TILT_SHIFT_MODES = ['radial', 'linear'] as const

/** Largest blur, as a fraction of document width. Beyond this it is mush, not an effect. */
export const MAX_TILT_BLUR = 0.06
/** Largest sharp region. Past this the effect cannot be seen at all. */
export const MAX_TILT_RADIUS = 1
/** Largest transition width. */
export const MAX_TILT_FEATHER = 1

const clamp = (v: number, lo: number, hi: number) =>
  Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : lo

/**
 * A fresh tilt shift for a mode.
 *
 * Centred, because the research pass measured that as the reference default,
 * and because a focus region that starts somewhere arbitrary reads as a bug.
 * The radius and feather are a quarter and an eighth of the document width —
 * large enough to see immediately, small enough to leave the effect obvious.
 */
export function createTiltShift(mode: TiltShift['mode']): TiltShift {
  return { mode, x: 0.5, y: 0.5, radius: 0.25, feather: 0.125, rotation: 0, blur: 0.02 }
}

/** Clamp every field into its documented range. */
export function normalizeTiltShift(tilt: TiltShift): TiltShift {
  return {
    mode: tilt.mode === 'linear' ? 'linear' : 'radial',
    // Beyond the document the region is still meaningful — a focus band can sit
    // half off-frame — but not unboundedly so.
    x: clamp(tilt.x, -1, 2),
    y: clamp(tilt.y, -1, 2),
    radius: clamp(tilt.radius, 0, MAX_TILT_RADIUS),
    feather: clamp(tilt.feather, 0, MAX_TILT_FEATHER),
    rotation: Number.isFinite(tilt.rotation) ? tilt.rotation : 0,
    blur: clamp(tilt.blur, 0, MAX_TILT_BLUR),
  }
}

/**
 * Whether the pass does anything.
 *
 * `blur: 0` is the off switch — a zero blur means the mix is between an image
 * and itself, so skipping is a provable no-op rather than an optimization.
 */
export function needsTiltShift(tilt: TiltShift | undefined): boolean {
  return !!tilt && clamp(tilt.blur, 0, MAX_TILT_BLUR) > 0
}

/** The focus geometry in document pixels, ready for the shader. */
export interface TiltShiftUniforms {
  /** 0 radial, 1 linear — the shader has no enums. */
  mode: number
  /** Focus centre in document pixels. */
  center: [number, number]
  /** Radius and feather in document pixels. */
  radius: number
  feather: number
  /** Unit vector normal to the band. Unused when radial. */
  normal: [number, number]
  /** Gaussian sigma in document pixels. */
  sigma: number
}

/**
 * Geometry in document pixels, for the renderer.
 *
 * The normalized fields are all relative to the document **width**, so this is
 * the single place the conversion happens — and it is the same arithmetic at
 * every scale, which is what makes preview and export agree.
 */
export function tiltShiftUniforms(
  tilt: TiltShift,
  width: number,
  height: number,
): TiltShiftUniforms {
  const t = normalizeTiltShift(tilt)
  return {
    mode: t.mode === 'linear' ? 1 : 0,
    center: [t.x * width, t.y * height],
    radius: t.radius * width,
    feather: t.feather * width,
    // The band runs perpendicular to this, so rotation 0 is a horizontal band.
    normal: [-Math.sin(t.rotation), Math.cos(t.rotation)],
    sigma: t.blur * width,
  }
}

/**
 * How blurred a point is: 0 fully sharp, 1 fully blurred.
 *
 * Duplicated from the shader deliberately — core cannot import SkSL, and this
 * is what lets the two properties that matter be *tested* rather than eyeballed:
 * the centre is exactly 0, and the value never decreases outward. A parity test
 * holds the two in step.
 */
export function tiltShiftBlurAt(
  tilt: TiltShift,
  point: { x: number; y: number },
  /**
   * `height / width` of the document.
   *
   * `point` is normalized per axis, so a y offset is a fraction of the *height*
   * and an x offset a fraction of the *width*; without this they are not the
   * same unit and a circle comes out an ellipse. Defaults to a square document.
   */
  heightOverWidth = 1,
): number {
  const t = normalizeTiltShift(tilt)
  if (t.blur === 0) return 0
  // Both offsets converted to fractions of the width, so a circle stays a circle.
  const dx = point.x - t.x
  const dy = (point.y - t.y) * heightOverWidth
  const distance =
    t.mode === 'linear'
      ? Math.abs(dx * -Math.sin(t.rotation) + dy * Math.cos(t.rotation))
      : Math.hypot(dx, dy)
  if (distance <= t.radius) return 0
  if (t.feather <= 0) return 1
  return smoothstep(t.radius, t.radius + t.feather, distance)
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x < edge0 ? 0 : 1
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)))
  return t * t * (3 - 2 * t)
}

/**
 * The patch that sets or clears the whole effect.
 *
 * `undefined` deletes the key through the reducer's deep merge, so turning tilt
 * shift off leaves nothing serialized rather than a zero-blur placeholder.
 */
export function tiltShiftPatch(tilt: TiltShift | undefined): { tiltShift: TiltShift | undefined } {
  return { tiltShift: tilt ? normalizeTiltShift(tilt) : undefined }
}

/**
 * Gesture arithmetic, applied against the state captured when the gesture began.
 *
 * Every one takes an `origin` rather than the live value, which is the rule the
 * media surface established: accumulating onto the current value re-bases on a
 * moving target, so a pinch drifts and a rotation gains. Pure, so the rule can
 * be tested without a touch.
 */

/** Move the focus centre by a normalized delta. */
export function moveTiltCenter(origin: TiltShift, dx: number, dy: number): TiltShift {
  return normalizeTiltShift({ ...origin, x: origin.x + dx, y: origin.y + dy })
}

/** Scale the sharp region, keeping the feather in proportion to it. */
export function scaleTiltRadius(origin: TiltShift, scale: number): TiltShift {
  const factor = Number.isFinite(scale) && scale > 0 ? scale : 1
  return normalizeTiltShift({
    ...origin,
    radius: origin.radius * factor,
    // Proportional, so a pinch cannot turn a soft edge hard as it grows.
    feather: origin.feather * factor,
  })
}

/** Rotate the band. A no-op in radial mode, where there is no orientation. */
export function rotateTiltBand(origin: TiltShift, delta: number): TiltShift {
  if (origin.mode !== 'linear') return normalizeTiltShift(origin)
  return normalizeTiltShift({
    ...origin,
    rotation: origin.rotation + (Number.isFinite(delta) ? delta : 0),
  })
}
