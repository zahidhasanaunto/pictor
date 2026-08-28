import { type Size, type Transform } from './types'

/** Whether the image fits inside the crop window or covers it. */
export type CropFit = 'contain' | 'cover'

/** The limits a crop transform is held within, derived from the fit. */
export interface CropTransformBounds {
  minScale: number
  maxScale: number
  minX: number
  maxX: number
  minY: number
  maxY: number
}

/**
 * Scale for an image whose natural width is one document width. `contain`
 * shows the complete source; `cover` guarantees no document background.
 */
function rotatedBaseSize(source: Size, viewport: Size, rotation: number): Size {
  const width = viewport.width
  const height = viewport.width * (source.height / source.width)
  const cos = Math.abs(Math.cos(rotation))
  const sin = Math.abs(Math.sin(rotation))
  return { width: width * cos + height * sin, height: width * sin + height * cos }
}

/**
 * The scale at which the source exactly satisfies `fit` in the viewport.
 *
 * Accounts for `rotation`, so a straightened image is measured by the box it
 * actually occupies rather than its unrotated size.
 */
export function cropFitScale(source: Size, viewport: Size, fit: CropFit, rotation = 0): number {
  if (source.width <= 0 || source.height <= 0 || viewport.width <= 0 || viewport.height <= 0) return 1
  const base = rotatedBaseSize(source, viewport, rotation)
  const widthScale = viewport.width / base.width
  const heightScale = viewport.height / base.height
  return fit === 'contain' ? Math.min(widthScale, heightScale) : Math.max(widthScale, heightScale)
}

/** Legal normalized centre positions for a scaled image inside the viewport. */
export function cropPanBounds(
  source: Size,
  viewport: Size,
  scale: number,
  minScale: number,
  maxScale: number,
  rotation = 0,
): CropTransformBounds {
  const base = rotatedBaseSize(source, viewport, rotation)
  const renderedWidth = base.width * scale
  const renderedHeight = base.height * scale
  const dx = Math.max(0, (renderedWidth - viewport.width) / (2 * viewport.width))
  const dy = Math.max(0, (renderedHeight - viewport.height) / (2 * viewport.height))
  return { minScale, maxScale, minX: 0.5 - dx, maxX: 0.5 + dx, minY: 0.5 - dy, maxY: 0.5 + dy }
}

/** Zoom around a normalized viewport focal point, preserving its content point. */
export function focalZoomTransform(base: Transform, scale: number, focal: { x: number; y: number }): Transform {
  const ratio = scale / Math.max(base.scale, 1e-6)
  return {
    ...base,
    scale,
    x: focal.x - (focal.x - base.x) * ratio,
    y: focal.y - (focal.y - base.y) * ratio,
  }
}

/** Hold a crop transform inside its bounds, so no background is exposed. */
export function clampCropTransform(transform: Transform, bounds: CropTransformBounds): Transform {
  const scale = Math.min(bounds.maxScale, Math.max(bounds.minScale, transform.scale))
  return {
    ...transform,
    scale,
    x: Math.min(bounds.maxX, Math.max(bounds.minX, transform.x)),
    y: Math.min(bounds.maxY, Math.max(bounds.minY, transform.y)),
  }
}

function resist(value: number, min: number, max: number, factor: number): number {
  if (value < min) return min - (min - value) * factor
  if (value > max) return max + (value - max) * factor
  return value
}

/** Rubber-band transform used only while fingers are down; settle by clamping. */
export function resistCropTransform(
  transform: Transform,
  bounds: CropTransformBounds,
  factor = 0.35,
): Transform {
  return {
    ...transform,
    scale: resist(transform.scale, bounds.minScale, bounds.maxScale, factor),
    x: resist(transform.x, bounds.minX, bounds.maxX, factor),
    y: resist(transform.y, bounds.minY, bounds.maxY, factor),
  }
}
