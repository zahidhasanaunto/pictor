import { type TextLayerData } from '@pictor-sdk/core'
import {
  PaintStyle,
  Skia,
  TextAlign,
  type SkParagraph,
  type SkTypefaceFontProvider,
} from '@shopify/react-native-skia'
import { clampFillRadius, perLineBoxes } from './textFill'
import { fontFamiliesFor, textMetricsFor } from './textMetrics'

/**
 * Text layout, as imperative primitives.
 *
 * Extracted from `TextLayer.tsx` so there is **one** text-layout formula with
 * two adapters over it: the image editor's React nodes, and the video
 * compositor's imperative draw. A second formula is how a caption wraps one way
 * in a photo and another way in a video of the same document, and neither side
 * would look wrong on its own.
 *
 * Everything here lays out at **document width**. That is what makes the result
 * resolution-independent: line breaks are decided in document units, and the
 * caller scales the laid-out paragraph into whatever it is drawing into. A
 * paragraph laid out at output width would wrap differently in a 390 px preview
 * than in a 4096 px export.
 *
 * @experimental
 */

const ALIGN = {
  left: TextAlign.Left,
  center: TextAlign.Center,
  right: TextAlign.Right,
} as const

/** A rounded box behind the text. @experimental */
export interface TextFillBox {
  x: number
  y: number
  width: number
  height: number
  /** Already clamped to the box. */
  radius: number
  color: string
}

/** A laid-out paragraph and the numbers that came out of laying it out. @experimental */
export interface TextParagraphLayout {
  paragraph: SkParagraph
  /** A second paragraph carrying the stroke, or null when there is no stroke. */
  stroke: SkParagraph | null
  /** The width the paragraph was laid out at, in document pixels. */
  widthPx: number
  /** The height it came out at, in document pixels. */
  heightPx: number
  /**
   * Natural size in **document-width units** — the 0..1 space layers live in.
   *
   * Exact, from the real layout, rather than core's character-count estimate.
   */
  natural: { width: number; height: number }
  fills: TextFillBox[]
}

/**
 * Build a paragraph for `data`, laid out for a document `docWidth` wide.
 *
 * `stroke` builds the outline pass instead of the fill pass — the same spans and
 * the same metrics, drawn with a stroking paint, so the two passes cannot
 * disagree about where a glyph sits.
 *
 * @experimental
 */
export function buildTextParagraph(
  data: TextLayerData,
  docWidth: number,
  fonts?: SkTypefaceFontProvider,
  stroke = false,
): SkParagraph {
  /*
    The provider is passed only when there is one.

    `ParagraphBuilder.Make(style, undefined)` is not the same call as
    `Make(style)`: the native binding reads the second argument as an object and
    throws `Value is undefined, expected an Object`. The image editor never hit
    it because it always has a font store; a host laying text out with system
    fonts alone does, immediately, inside `Make`.
  */
  const style = { textAlign: ALIGN[data.align] }
  const builder = fonts
    ? Skia.ParagraphBuilder.Make(style, fonts)
    : Skia.ParagraphBuilder.Make(style)
  for (const span of data.spans) {
    const metrics = textMetricsFor(span, data, docWidth)
    const spanStyle = {
      color: Skia.Color(span.color),
      fontFamilies: fontFamiliesFor(span),
      fontSize: metrics.fontSize,
      ...(span.fontWeight !== undefined ? { fontStyle: { weight: span.fontWeight } } : {}),
      ...(metrics.letterSpacing !== undefined ? { letterSpacing: metrics.letterSpacing } : {}),
      ...(metrics.heightMultiplier !== undefined
        ? { heightMultiplier: metrics.heightMultiplier }
        : {}),
      ...(metrics.shadow && data.shadow && !stroke
        ? {
            shadows: [
              {
                color: Skia.Color(data.shadow.color),
                blurRadius: metrics.shadow.blurRadius,
                offset: metrics.shadow.offset,
              },
            ],
          }
        : {}),
    }
    if (stroke && data.stroke && metrics.strokeWidth !== undefined) {
      const paint = Skia.Paint()
      paint.setStyle(PaintStyle.Stroke)
      paint.setStrokeWidth(metrics.strokeWidth)
      paint.setColor(Skia.Color(data.stroke.color))
      builder.pushStyle(spanStyle, paint)
    } else {
      builder.pushStyle(spanStyle)
    }
    builder.addText(span.text)
    builder.pop()
  }
  return builder.build()
}

/**
 * The fill boxes behind a laid-out paragraph, in document pixels.
 *
 * Separated from the drawing so both adapters place them identically — the
 * image editor emits `<RoundedRect>` nodes and the compositor draws rounded
 * rects, from the same list.
 *
 * @experimental
 */
export function textFillBoxes(
  paragraph: SkParagraph,
  data: TextLayerData,
  docWidth: number,
  heightPx: number,
): TextFillBox[] {
  if (!data.fill) return []
  const padding = data.fill.padding * docWidth
  const radius = data.fill.radius * docWidth
  const metrics = paragraph.getLineMetrics()
  const out: TextFillBox[] = []
  if (data.fill.mode === 'perLine') {
    // @experimental — one rounded box per line (spike outcome, Phase 2)
    const boxes = perLineBoxes(
      metrics.map((m) => ({
        x: m.left,
        y: m.baseline - m.ascent,
        width: m.width,
        height: m.ascent + m.descent,
      })),
      padding,
    )
    for (const box of boxes) {
      out.push({ ...box, radius: clampFillRadius(radius, box), color: data.fill.color })
    }
    return out
  }
  const widest = metrics.reduce(
    (acc, m) => ({
      left: Math.min(acc.left, m.left),
      right: Math.max(acc.right, m.left + m.width),
    }),
    { left: Infinity, right: -Infinity },
  )
  if (widest.right > widest.left) {
    const box = {
      x: widest.left - padding,
      y: -padding,
      width: widest.right - widest.left + padding * 2,
      height: heightPx + padding * 2,
    }
    out.push({ ...box, radius: clampFillRadius(radius, box), color: data.fill.color })
  }
  return out
}

/**
 * Lay `data` out for a document `docWidth` wide, and report everything about it.
 *
 * The single entry point both adapters call. Line breaks, height, fills and the
 * stroke pass all come out of this one call, so preview, export and the image
 * editor cannot disagree about any of them.
 *
 * @experimental
 */
export function layoutTextParagraph(
  data: TextLayerData,
  docWidth: number,
  fonts?: SkTypefaceFontProvider,
): TextParagraphLayout {
  const widthPx = data.maxWidth * docWidth
  const paragraph = buildTextParagraph(data, docWidth, fonts)
  paragraph.layout(widthPx)
  const heightPx = paragraph.getHeight()

  let stroke: SkParagraph | null = null
  if (data.stroke && data.stroke.width > 0) {
    stroke = buildTextParagraph(data, docWidth, fonts, true)
    stroke.layout(widthPx)
  }

  return {
    paragraph,
    stroke,
    widthPx,
    heightPx,
    natural: { width: data.maxWidth, height: heightPx / docWidth },
    fills: textFillBoxes(paragraph, data, docWidth, heightPx),
  }
}
