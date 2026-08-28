import { type ImageLayerData, type LutDefinition } from '@pictor/core'
import { Group, Image as SkiaImage, Rect } from '@shopify/react-native-skia'
import React from 'react'
import { placeLayer } from '../math/layout'
import { straightenCoverScale } from '../math/straighten'
import { buildColorPipelineFilter, pipelinePaint } from '../pipeline'
import { type SkiaRenderContext } from './types'

/**
 * The image layer: crop/straighten transform → LUT shader → adjustment chain.
 * Crop is a normalized rect within the source; straighten rotates the source
 * about the crop centre *before* the crop window is applied, exactly like the
 * IG crop tool.
 */
export function renderImageLayer(ctx: SkiaRenderContext): React.ReactNode {
  const { layer, document } = ctx
  const data = layer.data as ImageLayerData
  const image = ctx.assets.resolve(data.source)

  // natural (cropped) aspect drives the on-canvas size
  const crop = data.crop ?? { x: 0, y: 0, width: 1, height: 1 }
  const intrinsic =
    image !== null
      ? { width: image.width(), height: image.height() }
      : data.intrinsic.width > 0
        ? data.intrinsic
        : { width: 1, height: 1 }
  const cropped = {
    width: Math.max(1e-6, intrinsic.width * crop.width),
    height: Math.max(1e-6, intrinsic.height * crop.height),
  }
  // document-width units, matching corePlugin's image measure()
  const natural = { width: 1, height: cropped.height / cropped.width }
  const p = placeLayer(layer, natural, document)

  const outerTransform = [
    { translateX: p.cx },
    { translateY: p.cy },
    { rotate: p.rotation },
    { scaleX: p.flipX ? -1 : 1 },
    { scaleY: p.flipY ? -1 : 1 },
    { translateX: -p.ax * p.width },
    { translateY: -p.ay * p.height },
  ]

  if (image === null) {
    // failed/pending asset → placeholder box (onError surfaced by the canvas)
    return (
      <Group key={layer.id} transform={outerTransform}>
        <Rect x={0} y={0} width={p.width} height={p.height} color="#22222266" />
      </Group>
    )
  }

  // src crop window in source pixels
  const srcX = crop.x * intrinsic.width
  const srcY = crop.y * intrinsic.height
  const srcW = crop.width * intrinsic.width
  const fit = p.width / srcW // src px → layer px

  // color pipeline (LUT resolved through the registry + asset cache)
  let lutInput = null
  if (data.color.lut) {
    const def: LutDefinition | undefined = ctx.registry.luts.find(
      (l) => l.id === data.color.lut!.id,
    )
    const lutImage = def ? ctx.assets.resolve(def.source) : null
    if (lutImage) {
      lutInput = {
        image: lutImage,
        intensity: data.color.lut.intensity,
        size: def?.size ?? (64 as const),
      }
    }
  }
  const filter = buildColorPipelineFilter(data.color, lutInput, {
    width: p.width,
    height: p.height,
    tiltShift: data.tiltShift,
  })

  const content = (
    <Group clip={{ x: 0, y: 0, width: p.width, height: p.height }}>
      {/* straighten about the crop-window centre (zoomed to keep the window
          covered, like IG), then map src→layer px */}
      <Group
        transform={[
          { scale: straightenCoverScale(p.width, p.height, data.straighten ?? 0) },
          { rotate: data.straighten ?? 0 },
        ]}
        origin={{ x: p.width / 2, y: p.height / 2 }}
      >
        <Group transform={[{ scale: fit }, { translateX: -srcX }, { translateY: -srcY }]}>
          <SkiaImage
            image={image}
            x={0}
            y={0}
            width={intrinsic.width}
            height={intrinsic.height}
            fit="fill"
          />
        </Group>
      </Group>
    </Group>
  )

  return (
    <Group key={layer.id} transform={outerTransform}>
      {filter ? <Group layer={pipelinePaint(filter)}>{content}</Group> : content}
    </Group>
  )
}
