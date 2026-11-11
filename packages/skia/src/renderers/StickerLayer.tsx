import { type StickerLayerData } from '@pictor-sdk/core'
import { animatedFrameAt } from '@pictor-sdk/video-core'
import { BlendColor, Group, Image as SkiaImage, Paint, Rect } from '@shopify/react-native-skia'
import React from 'react'
import { placeLayer } from '../math/layout'
import { type SkiaRenderContext } from './types'

/**
 * Sticker layer: static images and animated GIF frames.
 *
 * An animated layer is never drawn as its first frame when decoding is not
 * ready. It draws a clearly inactive placeholder instead, so a missing decoder
 * cannot masquerade as a valid still. Frame choice comes from the shared timing
 * helper, using the playhead time supplied by the renderer.
 */
export function renderStickerLayer(ctx: SkiaRenderContext): React.ReactNode {
  const { layer, document } = ctx
  const data = layer.data as StickerLayerData
  const animated = data.animated === true && data.animation !== undefined
  const decoded = animated ? ctx.assets.resolveAnimation?.(data.source) ?? null : null
  const frame = animated
    ? decoded !== null
      ? decoded.frames[animatedFrameAt(decoded.schedule, Math.round((ctx.time ?? 0) * 1_000_000))] ?? null
      : null
    : null
  const image = animated ? frame : ctx.assets.resolve(data.source)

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
        <Rect x={0} y={0} width={p.width} height={p.height} color={animated ? '#55222222' : '#22222266'} />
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
