import { type ShapeLayerData } from '@pictor-sdk/core'
import { Group, Path, Rect, RoundedRect, Oval } from '@shopify/react-native-skia'
import React from 'react'
import { placeLayer } from '../math/layout'
import { type SkiaRenderContext } from './types'

/** Shapes have no intrinsic aspect: natural size is a document-width square. */
export function renderShapeLayer(ctx: SkiaRenderContext): React.ReactNode {
  const { layer, document } = ctx
  const data = layer.data as ShapeLayerData
  const p = placeLayer(layer, { width: 1, height: 1 }, document)

  const transform = [
    { translateX: p.cx },
    { translateY: p.cy },
    { rotate: p.rotation },
    { scaleX: p.flipX ? -1 : 1 },
    { scaleY: p.flipY ? -1 : 1 },
    { translateX: -p.ax * p.width },
    { translateY: -p.ay * p.height },
  ]

  const strokeWidth = (data.stroke?.width ?? 0) * document.size.width
  const shapes: React.ReactNode[] = []
  const paints: Array<{ color: string; style: 'fill' | 'stroke' }> = []
  if (data.fill) paints.push({ color: data.fill, style: 'fill' })
  if (data.stroke) paints.push({ color: data.stroke.color, style: 'stroke' })

  for (const [i, paint] of paints.entries()) {
    const common = {
      key: i,
      color: paint.color,
      style: paint.style,
      strokeWidth: paint.style === 'stroke' ? strokeWidth : undefined,
    }
    if (data.kind === 'rect') {
      const r = (data.cornerRadius ?? 0) * p.width
      shapes.push(
        r > 0 ? (
          <RoundedRect x={0} y={0} width={p.width} height={p.height} r={r} {...common} />
        ) : (
          <Rect x={0} y={0} width={p.width} height={p.height} {...common} />
        ),
      )
    } else if (data.kind === 'ellipse') {
      shapes.push(<Oval x={0} y={0} width={p.width} height={p.height} {...common} />)
    } else if (data.kind === 'path' && data.path) {
      // normalized SVG path scaled into the layer box
      shapes.push(
        <Group key={`g${i}`} transform={[{ scaleX: p.width }, { scaleY: p.height }]}>
          <Path
            path={data.path}
            color={paint.color}
            style={paint.style}
            strokeWidth={paint.style === 'stroke' ? strokeWidth / p.width : undefined}
          />
        </Group>,
      )
    }
  }

  return (
    <Group key={layer.id} transform={transform}>
      {shapes}
    </Group>
  )
}
