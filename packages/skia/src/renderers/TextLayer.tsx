import { type TextLayerData } from '@pictor-sdk/core'
import { Group, Paragraph, RoundedRect } from '@shopify/react-native-skia'
import React from 'react'
import { placeLayer } from '../math/layout'
import { layoutTextParagraph } from './paragraph'
import { type SkiaRenderContext } from './types'

/**
 * Text layer: Skia Paragraph with per-span styling, optional block or
 * per-line rounded fill (@experimental), stroke and shadow.
 *
 * A **React adapter over `layoutTextParagraph`**, which is also what the video
 * compositor's overlay renderer draws from. The layout — spans, wrapping,
 * height, fill boxes, the stroke pass — happens there; this function turns the
 * result into nodes and places the layer. Two formulas would let a caption wrap
 * one way here and another way in a video of the same document.
 */
export function renderTextLayer(ctx: SkiaRenderContext): React.ReactNode {
  const { layer, document } = ctx
  const data = layer.data as TextLayerData
  const docWidth = document.size.width
  const laid = layoutTextParagraph(data, docWidth, ctx.fonts?.provider)

  // Publish the drawn box so hit-testing and selection use it rather than
  // core's character-count estimate. Not document state: see textMeasureStore.
  ctx.textMeasures?.set(layer.id, laid.natural)
  const p = placeLayer(layer, laid.natural, document)
  const transform = [
    { translateX: p.cx },
    { translateY: p.cy },
    { rotate: p.rotation },
    { scaleX: p.flipX ? -1 : 1 },
    { scaleY: p.flipY ? -1 : 1 },
    { translateX: -p.ax * p.width },
    { translateY: -p.ay * p.height },
    // paragraph laid out at document scale; fit into the layer box
    { scale: p.width / laid.widthPx },
  ]

  return (
    <Group key={layer.id} transform={transform}>
      {laid.fills.map((box, i) => (
        <RoundedRect
          key={`fill-${i}`}
          x={box.x}
          y={box.y}
          width={box.width}
          height={box.height}
          r={box.radius}
          color={box.color}
        />
      ))}
      {laid.stroke ? (
        <Paragraph paragraph={laid.stroke} x={0} y={0} width={laid.widthPx} />
      ) : null}
      <Paragraph paragraph={laid.paragraph} x={0} y={0} width={laid.widthPx} />
    </Group>
  )
}
