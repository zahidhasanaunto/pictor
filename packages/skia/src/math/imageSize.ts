import { type Size } from '@pictor/core'

/**
 * The size geometry should use: the decoded size when available, the layer's
 * declared intrinsic when it is usable, and a square as the last resort.
 *
 * `ImageLayerData.intrinsic` is a hint, not a fact — a host that only has a
 * remote URL stores `0 × 0`, and a host that read raw EXIF may store the
 * pre-rotation dimensions. The renderer always draws with the decoded image's
 * real size, so anything computing geometry (fit, bounds, reset, double-tap)
 * has to prefer the same number or gestures and pixels disagree about aspect.
 *
 * Pure and Skia-free, so the precedence is testable without a decoder.
 */
export function preferResolvedSize(
  resolved: Size | null,
  declared: Size | undefined,
  fallback: Size = { width: 1, height: 1 },
): Size {
  if (resolved && resolved.width > 0 && resolved.height > 0) return resolved
  if (declared && declared.width > 0 && declared.height > 0) return declared
  return fallback
}
