import { type Size } from '@pictor-sdk/core'

/**
 * A decoded size together with the source it was decoded from.
 *
 * The pairing is the point: a bare `Size` cannot say *which* image it measured,
 * so a component that switches sources would keep reporting the old one until
 * the new one resolved.
 */
export interface ResolvedSizeState {
  source: unknown
  size: Size
}

/**
 * The decoded size, but only when it belongs to `source`.
 *
 * Switching sources returns `null` synchronously — during the very render that
 * changes the source, before any effect runs — so geometry falls back to the
 * new layer's declared intrinsic instead of borrowing the previous image's
 * aspect ratio. A late resolution from the abandoned source cannot win either,
 * because its state no longer matches the current source.
 */
export function selectResolvedSize(
  state: ResolvedSizeState | null,
  source: unknown,
): Size | null {
  if (!state || source == null) return null
  return state.source === source ? state.size : null
}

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
