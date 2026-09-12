import { smoothStroke, type DrawLayerData, type Stroke } from '@pictor-sdk/core'
import { BlendMode as SkBlendMode, Blur, Group, Path, Skia, type SkPath } from '@shopify/react-native-skia'
import React from 'react'
import { type SkiaRenderContext } from './types'

/** Build the smoothed SkPath for a stroke in document pixels. */
function strokePath(stroke: Stroke, docW: number, docH: number): SkPath {
  const path = Skia.Path.Make()
  const segments = smoothStroke(stroke.points)
  if (segments.length === 0) {
    const p = stroke.points[0]
    if (p) {
      // dot: tiny segment so a stroked path still draws
      path.moveTo(p.x * docW, p.y * docH)
      path.lineTo(p.x * docW + 0.01, p.y * docH)
    }
    return path
  }
  path.moveTo(segments[0]!.p0.x * docW, segments[0]!.p0.y * docH)
  for (const s of segments) {
    path.cubicTo(s.c1.x * docW, s.c1.y * docH, s.c2.x * docW, s.c2.y * docH, s.p1.x * docW, s.p1.y * docH)
  }
  return path
}

function averagePressure(stroke: Stroke): number {
  const pts = stroke.points
  if (pts.length === 0) return 1
  let sum = 0
  for (const p of pts) sum += p.pressure ?? 1
  return sum / pts.length
}

/**
 * Draw layer: strokes as smoothed paths. Brushes:
 *  pen         solid, round caps
 *  marker      wide, slightly translucent, square-ish feel
 *  highlighter half opacity, multiply blend
 *  neon        bright core over a blurred duplicate
 *  eraser      punches through the draw layer only (blendMode clear inside
 *              the layer's own saveLayer — never erases other layers)
 */
export function renderDrawLayer(ctx: SkiaRenderContext): React.ReactNode {
  const { layer, document } = ctx
  const data = layer.data as DrawLayerData
  const docW = document.size.width
  const docH = document.size.height

  const nodes: React.ReactNode[] = []
  for (const [i, stroke] of data.strokes.entries()) {
    const path = strokePath(stroke, docW, docH)
    const width = Math.max(0.5, stroke.width * docW * averagePressure(stroke))
    const key = `s${i}`
    switch (stroke.brush) {
      case 'pen':
        nodes.push(
          <Path key={key} path={path} style="stroke" strokeWidth={width} strokeCap="round" strokeJoin="round" color={stroke.color} />,
        )
        break
      case 'marker':
        nodes.push(
          <Path key={key} path={path} style="stroke" strokeWidth={width * 1.6} strokeCap="square" strokeJoin="round" color={stroke.color} opacity={0.85} />,
        )
        break
      case 'highlighter':
        nodes.push(
          <Path key={key} path={path} style="stroke" strokeWidth={width * 2.2} strokeCap="butt" strokeJoin="round" color={stroke.color} opacity={0.5} blendMode="multiply" />,
        )
        break
      case 'neon':
        nodes.push(
          <Group key={key}>
            {/* blurred halo underneath */}
            <Path path={path} style="stroke" strokeWidth={width * 2.4} strokeCap="round" strokeJoin="round" color={stroke.color} opacity={0.9}>
              <Blur blur={width * 0.8} />
            </Path>
            <Path path={path} style="stroke" strokeWidth={width * 0.7} strokeCap="round" strokeJoin="round" color="#ffffff" />
          </Group>,
        )
        break
      case 'eraser':
        nodes.push(
          <Path key={key} path={path} style="stroke" strokeWidth={width * 1.6} strokeCap="round" strokeJoin="round" color="#000000" blendMode="clear" />,
        )
        break
    }
  }

  // saveLayer so eraser 'clear' only affects this draw layer
  const paint = Skia.Paint()
  paint.setBlendMode(SkBlendMode.SrcOver)
  return (
    <Group key={layer.id} layer={paint}>
      {nodes}
    </Group>
  )
}
