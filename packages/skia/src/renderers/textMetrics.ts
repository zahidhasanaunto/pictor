import { type TextLayerData, type TextSpan } from '@pictor-sdk/core'

/**
 * The document-pixel numbers a text span renders with.
 *
 * Split out of the renderer because this is where preview/export parity is
 * actually decided: every one of these is a normalized document fraction
 * multiplied by the document width, so the same document produces the same
 * *relative* result at any `scale`. A value that forgot to scale — a shadow
 * offset in raw points, say — would look right in preview and wrong in export,
 * and no Skia runtime is needed to catch that.
 */
export interface TextMetrics {
  /** Font size in document pixels. */
  fontSize: number
  /** Letter spacing in document pixels, when the span sets it. */
  letterSpacing?: number
  /** Line-height multiplier — already relative, so it is *not* scaled. */
  heightMultiplier?: number
  /** Shadow in document pixels, when the layer has one. */
  shadow?: { blurRadius: number; offset: { x: number; y: number } }
  /** Stroke width in document pixels, when the layer has one. */
  strokeWidth?: number
}

/** Everything about a span that is a length, converted to document pixels. */
export function textMetricsFor(
  span: TextSpan,
  data: TextLayerData,
  docWidth: number,
): TextMetrics {
  const metrics: TextMetrics = { fontSize: span.fontSize * docWidth }
  if (span.letterSpacing !== undefined) metrics.letterSpacing = span.letterSpacing * docWidth
  // A multiplier of the font size, so it must NOT be scaled again.
  if (span.lineHeight !== undefined) metrics.heightMultiplier = span.lineHeight
  if (data.shadow) {
    metrics.shadow = {
      blurRadius: data.shadow.blur * docWidth,
      offset: { x: data.shadow.dx * docWidth, y: data.shadow.dy * docWidth },
    }
  }
  if (data.stroke) metrics.strokeWidth = data.stroke.width * docWidth
  return metrics
}

/**
 * The font families to try for a span, most specific first.
 *
 * The system face is always appended so a span never resolves to nothing: a
 * custom family that has not loaded — or failed to — falls back to something
 * legible rather than rendering blank while the user types.
 */
export function fontFamiliesFor(span: TextSpan): string[] {
  return span.fontFamily === 'System' ? ['System'] : [span.fontFamily, 'System']
}

/** Whether a layer has any text worth laying out. */
export function hasVisibleText(data: TextLayerData): boolean {
  return data.spans.some((span) => span.text.length > 0)
}
