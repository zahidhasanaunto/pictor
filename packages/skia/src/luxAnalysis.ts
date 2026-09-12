import { defaultLuxAnalyzer, type ImageStatistics, type LuxAnalysis, type LuxAnalyzer } from '@pictor-sdk/core'
import { AlphaType, ColorType, Skia, type SkImage } from '@shopify/react-native-skia'
import { luminanceHistogram, LUX_HISTOGRAM_BUCKETS } from './math/histogram'

/**
 * Image statistics for Lux — the half of the analysis that needs pixels.
 *
 * Core defines the analyzer contract but cannot decode an image (invariant 5),
 * so the renderer supplies the statistics and core does the arithmetic.
 *
 * @experimental
 */

/**
 * Edge length the image is scaled to before its histogram is taken.
 *
 * Statistics are distributional, so a thumbnail carries the same answer as the
 * full frame; 96² is ~9k samples, plenty for percentiles at 64 buckets, and
 * avoids pulling tens of megabytes out of a full-resolution photograph.
 */
export const LUX_SAMPLE_SIZE = 96

/**
 * Take the luminance statistics of an image.
 *
 * Analyses the **source image**, not the current pipeline output: if the
 * proposal moved every time the user nudged contrast, Lux would feel like it
 * was fighting the other tools. It is a reading of the photograph, taken once.
 *
 * Returns null when the platform declines the offscreen surface or the pixel
 * read — Lux then simply stays unavailable rather than proposing from nothing.
 */
export function imageStatistics(image: SkImage, sampleSize = LUX_SAMPLE_SIZE): ImageStatistics | null {
  const width = image.width()
  const height = image.height()
  if (!(width > 0) || !(height > 0)) return null

  const scale = Math.min(1, sampleSize / Math.max(width, height))
  const w = Math.max(1, Math.round(width * scale))
  const h = Math.max(1, Math.round(height * scale))

  const surface = Skia.Surface.MakeOffscreen(w, h)
  if (!surface) return null
  const canvas = surface.getCanvas()
  canvas.drawImageRect(
    image,
    Skia.XYWHRect(0, 0, width, height),
    Skia.XYWHRect(0, 0, w, h),
    Skia.Paint(),
  )
  const snapshot = surface.makeImageSnapshot()
  const pixels = snapshot.readPixels(0, 0, {
    width: w,
    height: h,
    colorType: ColorType.RGBA_8888,
    alphaType: AlphaType.Unpremul,
  })
  surface.dispose?.()
  if (!pixels) return null
  return { histogram: luminanceHistogram(pixels, LUX_HISTOGRAM_BUCKETS) }
}

/**
 * Propose a Lux correction for an image.
 *
 * The analyzer is injectable so a host can substitute its own; the result is
 * meant to be **stored in the document**, not recomputed at render time — that
 * is what keeps an export identical to the preview the user approved, and what
 * stops a future analyzer from silently restyling old documents.
 */
export function analyzeLux(
  image: SkImage,
  analyzer: LuxAnalyzer = defaultLuxAnalyzer,
  sampleSize = LUX_SAMPLE_SIZE,
): LuxAnalysis | null {
  const stats = imageStatistics(image, sampleSize)
  return stats ? analyzer(stats) : null
}
