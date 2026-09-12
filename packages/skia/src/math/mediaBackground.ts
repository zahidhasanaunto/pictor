import { type MediaBackground, type Size } from '@pictor-sdk/core'

/**
 * Pure maths for the derived Story background — the cover-fill drawn behind
 * base media that does not cover the canvas.
 *
 * Skia-free so the colour grading and the fill geometry are unit-testable in
 * plain Node; `ImageLayer` supplies the actual draw.
 */

/** Rec. 709 luma weights, the same basis the adjustment chain uses. */
const LUMA_R = 0.213
const LUMA_G = 0.715
const LUMA_B = 0.072

/**
 * 4×5 colour matrix that desaturates then darkens, so the fill reads as
 * background rather than competing with the sharp photo above it.
 *
 * @param darken 0..1 — how far RGB is scaled toward black.
 * @param desaturate 0..1 — 0 keeps the source colour, 1 is fully greyscale.
 */
export function backgroundColorMatrix(darken: number, desaturate: number): number[] {
  const s = 1 - Math.min(1, Math.max(0, desaturate))
  const k = 1 - Math.min(1, Math.max(0, darken))
  // saturation matrix, then a uniform multiply for the darkening
  const r = LUMA_R * (1 - s)
  const g = LUMA_G * (1 - s)
  const b = LUMA_B * (1 - s)
  return [
    k * (r + s), k * g, k * b, 0, 0,
    k * r, k * (g + s), k * b, 0, 0,
    k * r, k * g, k * (b + s), 0, 0,
    0, 0, 0, 1, 0,
  ]
}

export interface BackgroundFill {
  x: number
  y: number
  width: number
  height: number
}

/**
 * Cover geometry for the fill, in document pixels: the source scaled to the
 * smallest size that covers the canvas, centred. Aspect is preserved, so the
 * fill is never stretched.
 */
export function backgroundFillGeometry(intrinsic: Size, canvas: Size): BackgroundFill {
  if (intrinsic.width <= 0 || intrinsic.height <= 0) {
    return { x: 0, y: 0, width: canvas.width, height: canvas.height }
  }
  const scale = Math.max(canvas.width / intrinsic.width, canvas.height / intrinsic.height)
  const width = intrinsic.width * scale
  const height = intrinsic.height * scale
  return { x: (canvas.width - width) / 2, y: (canvas.height - height) / 2, width, height }
}

/**
 * Blur sigma in document pixels.
 *
 * Expressed as a fraction of document width so it is scale-invariant: runtime
 * image filters evaluate in the layer's local document space, so preview and
 * export blur identically without the sigma being touched.
 */
export function backgroundBlurSigma(background: MediaBackground, canvas: Size): number {
  return Math.max(0, background.blur) * canvas.width
}
