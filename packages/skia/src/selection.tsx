import {
  layerBoxPx,
  layerNaturalSize,
  type EditorDocument,
  type EditorRegistry,
} from '@pictor/core'
import { Circle, DashPathEffect, Group, Rect } from '@shopify/react-native-skia'
import React, { type ReactNode } from 'react'
import { type AssetCache } from './assets'

/**
 * Selection chrome: dashed bbox + four corner handles, rendered ONLY when
 * !isExport (invariant 1 — export never sees chrome). Sizes are divided by
 * the render scale so the chrome stays constant-size on screen.
 */
export function renderSelectionChrome(
  doc: EditorDocument,
  selection: string[],
  registry: EditorRegistry,
  _assets: AssetCache,
  scale = 1,
): ReactNode {
  const nodes: ReactNode[] = []
  for (const id of selection) {
    const layer = doc.layers.find((l) => l.id === id)
    if (!layer || layer.hidden) continue
    const natural = layerNaturalSize(layer, registry, doc)
    const { width, height } = layerBoxPx(layer, natural, doc)
    const anchor = layer.transform.anchor ?? { x: 0.5, y: 0.5 }
    const strokeWidth = 1.5 / scale
    const handleR = 5 / scale
    const transform = [
      { translateX: layer.transform.x * doc.size.width },
      { translateY: layer.transform.y * doc.size.height },
      { rotate: layer.transform.rotation },
      { translateX: -anchor.x * width },
      { translateY: -anchor.y * height },
    ]
    nodes.push(
      <Group key={`sel-${id}`} transform={transform}>
        <Rect
          x={0}
          y={0}
          width={width}
          height={height}
          style="stroke"
          strokeWidth={strokeWidth}
          color="#ffffffcc"
        >
          <DashPathEffect intervals={[6 / scale, 4 / scale]} />
        </Rect>
        {(
          [
            [0, 0],
            [width, 0],
            [0, height],
            [width, height],
          ] as const
        ).map(([hx, hy], i) => (
          <Circle key={i} cx={hx} cy={hy} r={handleR} color="#ffffff" />
        ))}
      </Group>,
    )
  }
  return nodes
}
