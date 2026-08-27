/**
 * Luminance histogram from raw pixels — the input a Lux analyzer reasons about.
 *
 * Pure and free of any Skia or React Native import, so it is testable in plain
 * Node alongside the rest of `math/`. The Skia-facing part (getting pixels out
 * of an `SkImage`) lives in `../luxAnalysis`.
 */

/**
 * Bucket count for Lux statistics.
 *
 * 64 is enough to place the 2nd and 98th percentiles to within ~1.5/255, which
 * is finer than any correction Lux proposes, and small enough that the analysis
 * serializes and compares cheaply.
 */
export const LUX_HISTOGRAM_BUCKETS = 64

/** Rec. 709 luma — matches the weights the effects shader already uses. */
const LUMA_R = 0.2126
const LUMA_G = 0.7152
const LUMA_B = 0.0722

/**
 * Weighted luminance histogram of RGBA pixels.
 *
 * Accepts the two layouts `SkImage.readPixels` returns: `Uint8Array` with
 * 0..255 channels, and `Float32Array` with 0..1 channels.
 *
 * Fully transparent pixels are skipped — a transparent border would otherwise
 * read as a large black region and make the analyzer propose a shadow lift for
 * pixels nobody can see.
 */
export function luminanceHistogram(
  pixels: Uint8Array | Float32Array | number[],
  buckets = LUX_HISTOGRAM_BUCKETS,
): number[] {
  const n = Math.max(1, Math.floor(buckets))
  const histogram = new Array<number>(n).fill(0)
  const float = pixels instanceof Float32Array
  const scale = float ? 1 : 1 / 255
  for (let i = 0; i + 3 < pixels.length; i += 4) {
    const a = (pixels[i + 3] as number) * scale
    if (a <= 0) continue
    const y =
      LUMA_R * (pixels[i] as number) * scale +
      LUMA_G * (pixels[i + 1] as number) * scale +
      LUMA_B * (pixels[i + 2] as number) * scale
    const bucket = Math.min(n - 1, Math.max(0, Math.floor(y * n)))
    histogram[bucket] = (histogram[bucket] as number) + a
  }
  return histogram
}
