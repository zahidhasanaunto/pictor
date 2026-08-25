import { Group, Rect } from '@shopify/react-native-skia'
import React from 'react'
import { placeLayer } from '../math/layout'
import { type SkiaRenderContext } from './types'

/** Unknown layer types (unclaimed plugin layers) render a quiet placeholder. */
export function renderPlaceholderLayer(ctx: SkiaRenderContext): React.ReactNode {
  const { layer, document } = ctx
  const measure = ctx.registry.layerTypes.get(layer.type)?.measure
  const natural = measure ? measure(layer.data, document) : { width: 0.4, height: 0.4 }
  const p = placeLayer(layer, natural, document)
  return (
    <Group
      key={layer.id}
      transform={[
        { translateX: p.cx },
        { translateY: p.cy },
        { rotate: p.rotation },
        { translateX: -p.ax * p.width },
        { translateY: -p.ay * p.height },
      ]}
    >
      <Rect x={0} y={0} width={p.width} height={p.height} color="#80808033" />
    </Group>
  )
}
