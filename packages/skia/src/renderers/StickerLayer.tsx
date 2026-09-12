import { type StickerLayerData } from '@pictor-sdk/core'
import { BlendColor, Group, Image as SkiaImage, Paint, Rect } from '@shopify/react-native-skia'
import React from 'react'
import { placeLayer } from '../math/layout'
import { type SkiaRenderContext } from './types'

/**
 * Sticker layer: static images (and the first frame of animated sources —
 * DECISION: animation playback is out of scope until the timeline exists).
 * Optional tint multiplies a color over the sticker (template stickers).
 */
export function renderStickerLayer(ctx: SkiaRenderContext): React.ReactNode {
  const { layer, document } = ctx
  const data = layer.data as StickerLayerData
  const image = ctx.assets.resolve(data.source)

  const intrinsic =
    image !== null
      ? { width: image.width(), height: image.height() }
      : data.intrinsic.width > 0
        ? data.intrinsic
        : { width: 1, height: 1 }
  // stickers default to 0.3 doc-width at scale 1 (matches corePlugin.measure)
  const natural = { width: 0.3, height: (0.3 * intrinsic.height) / intrinsic.width }
  const p = placeLayer(layer, natural, document)

  const transform = [
    { translateX: p.cx },
    { translateY: p.cy },
    { rotate: p.rotation },
    { scaleX: p.flipX ? -1 : 1 },
    { scaleY: p.flipY ? -1 : 1 },
    { translateX: -p.ax * p.width },
    { translateY: -p.ay * p.height },
  ]

  if (image === null) {
    return (
      <Group key={layer.id} transform={transform}>
        <Rect x={0} y={0} width={p.width} height={p.height} color="#22222266" />
      </Group>
    )
  }

  return (
    <Group key={layer.id} transform={transform}>
      {data.tint ? (
        <SkiaImage image={image} x={0} y={0} width={p.width} height={p.height} fit="contain">
          <Paint>
            <BlendColor color={data.tint} mode="srcIn" />
          </Paint>
        </SkiaImage>
      ) : (
        <SkiaImage image={image} x={0} y={0} width={p.width} height={p.height} fit="contain" />
      )}
    </Group>
  )
}
