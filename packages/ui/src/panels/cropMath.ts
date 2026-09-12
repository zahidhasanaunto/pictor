import { type Rect, type Size } from '@pictor-sdk/core'

/**
 * Pure crop math for the Crop tool (unit-tested in Node).
 *
 * Aspect selection: the document canvas takes the chosen aspect (constant
 * width) and the image layer gets a maximal centred crop matching it.
 */
export function canvasSizeForAspect(current: Size, aspect: number | 'free'): Size {
  if (aspect === 'free') return current
  return { width: current.width, height: Math.round(current.width / aspect) }
}

/** Maximal centred crop (normalized within the source) with the given aspect. */
export function centeredCropForAspect(intrinsic: Size, aspect: number): Rect {
  const sourceAspect = intrinsic.width / intrinsic.height
  if (sourceAspect > aspect) {
    // source is wider → crop the sides
    const width = aspect / sourceAspect
    return { x: (1 - width) / 2, y: 0, width, height: 1 }
  }
  // source is taller → crop top/bottom
  const height = sourceAspect / aspect
  return { x: 0, y: (1 - height) / 2, width: 1, height }
}

/** The straighten dial's range: ±45°, in radians. */
export const STRAIGHTEN_LIMIT = (45 * Math.PI) / 180

/** Straighten dial value (-1..1) ↔ radians (±45°). */
export function straightenToRadians(value: number): number {
  return Math.max(-1, Math.min(1, value)) * STRAIGHTEN_LIMIT
}
/** Radians to dial value (-1..1), clamped to the limit. */
export function radiansToStraighten(rad: number): number {
  return Math.max(-1, Math.min(1, rad / STRAIGHTEN_LIMIT))
}
