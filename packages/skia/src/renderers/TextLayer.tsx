import { type TextLayerData } from '@pictor/core'
import {
  Group,
  PaintStyle,
  Paragraph,
  RoundedRect,
  Skia,
  TextAlign,
  type SkParagraph,
} from '@shopify/react-native-skia'
import React from 'react'
import { placeLayer } from '../math/layout'
import { clampFillRadius, perLineBoxes } from './textFill'
import { fontFamiliesFor, textMetricsFor } from './textMetrics'
import { type SkiaRenderContext } from './types'

const ALIGN = {
  left: TextAlign.Left,
  center: TextAlign.Center,
  right: TextAlign.Right,
} as const

function buildParagraph(
  data: TextLayerData,
  docWidth: number,
  ctx: SkiaRenderContext,
  stroke = false,
): SkParagraph {
  const builder = Skia.ParagraphBuilder.Make({ textAlign: ALIGN[data.align] }, ctx.fonts?.provider)
  for (const span of data.spans) {
    const metrics = textMetricsFor(span, data, docWidth)
    const style = {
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
      builder.pushStyle(style, paint)
    } else {
      builder.pushStyle(style)
    }
    builder.addText(span.text)
    builder.pop()
  }
  return builder.build()
}

/**
 * Text layer: Skia Paragraph with per-span styling, optional block or
 * per-line rounded fill (@experimental), stroke and shadow.
 */
export function renderTextLayer(ctx: SkiaRenderContext): React.ReactNode {
  const { layer, document } = ctx
  const data = layer.data as TextLayerData
  const docWidth = document.size.width
  const widthPx = data.maxWidth * docWidth

  const paragraph = buildParagraph(data, docWidth, ctx)
  paragraph.layout(widthPx)
  const heightPx = paragraph.getHeight()

  // natural size in doc-width units — exact, from the real layout
  const natural = { width: data.maxWidth, height: heightPx / docWidth }
  // Publish it so hit-testing and selection use the drawn box rather than
  // core's character-count estimate. Not document state: see textMeasureStore.
  ctx.textMeasures?.set(layer.id, natural)
  const p = placeLayer(layer, natural, document)
  const transform = [
    { translateX: p.cx },
    { translateY: p.cy },
    { rotate: p.rotation },
    { scaleX: p.flipX ? -1 : 1 },
    { scaleY: p.flipY ? -1 : 1 },
    { translateX: -p.ax * p.width },
    { translateY: -p.ay * p.height },
    // paragraph laid out at document scale; fit into the layer box
    { scale: p.width / widthPx },
  ]

  const fills: React.ReactNode[] = []
  if (data.fill) {
    const padding = data.fill.padding * docWidth
    const radius = data.fill.radius * docWidth
    const metrics = paragraph.getLineMetrics()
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
      for (const [i, box] of boxes.entries()) {
        fills.push(
          <RoundedRect
            key={`fill-${i}`}
            x={box.x}
            y={box.y}
            width={box.width}
            height={box.height}
            r={clampFillRadius(radius, box)}
            color={data.fill.color}
          />,
        )
      }
    } else {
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
        fills.push(
          <RoundedRect
            key="fill"
            x={box.x}
            y={box.y}
            width={box.width}
            height={box.height}
            r={clampFillRadius(radius, box)}
            color={data.fill.color}
          />,
        )
      }
    }
  }

  let strokeNode: React.ReactNode = null
  if (data.stroke && data.stroke.width > 0) {
    const strokeParagraph = buildParagraph(data, docWidth, ctx, true)
    strokeParagraph.layout(widthPx)
    strokeNode = <Paragraph paragraph={strokeParagraph} x={0} y={0} width={widthPx} />
  }

  return (
    <Group key={layer.id} transform={transform}>
      {fills}
      {strokeNode}
      <Paragraph paragraph={paragraph} x={0} y={0} width={widthPx} />
    </Group>
  )
}
