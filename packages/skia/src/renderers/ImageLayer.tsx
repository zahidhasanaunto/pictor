import {
  isBaseImageLayer,
  mediaBackgroundFromProfile,
  type ImageLayerData,
  type LutDefinition,
  type MediaBackground,
  type Size,
} from '@pictor/core'
import { Group, Image as SkiaImage, Rect, Skia, TileMode } from '@shopify/react-native-skia'
import React from 'react'
import { placeLayer } from '../math/layout'
import {
  backgroundBlurSigma,
  backgroundColorMatrix,
  backgroundFillGeometry,
} from '../math/mediaBackground'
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

  // Derived background: a blurred cover copy of the SAME image, drawn beneath
  // the sharp foreground wherever the media does not cover the canvas. It lives
  // inside renderDocument, so it is in the export by construction, and it reuses
  // the one decoded SkImage rather than adding a second layer or asset.
  const background =
    isBaseImageLayer(document.layers, layer.id)
      ? mediaBackgroundFromProfile(ctx.registry.profile.interaction?.media)
      : null

  const backgroundNode =
    background && image !== null ? (
      <Group layer={backgroundPaint(background, document.size)}>
        <SkiaImage image={image} {...backgroundFillGeometry(intrinsic, document.size)} fit="fill" />
      </Group>
    ) : null

  const foreground = (
    <Group transform={outerTransform}>
      {filter ? <Group layer={pipelinePaint(filter)}>{content}</Group> : content}
    </Group>
  )

  if (!backgroundNode) return <Group key={layer.id}>{foreground}</Group>
  return (
    <Group key={layer.id}>
      {backgroundNode}
      {foreground}
    </Group>
  )
}

/** Blur + darken/desaturate, composed into one saveLayer paint. */
function backgroundPaint(background: MediaBackground, canvas: Size) {
  const sigma = backgroundBlurSigma(background, canvas)
  const colorFilter = Skia.ColorFilter.MakeMatrix(
    backgroundColorMatrix(background.darken, background.desaturate),
  )
  const graded = Skia.ImageFilter.MakeColorFilter(colorFilter, null)
  const blurred =
    sigma > 0 ? Skia.ImageFilter.MakeBlur(sigma, sigma, TileMode.Clamp, graded) : graded
  const paint = Skia.Paint()
  paint.setImageFilter(blurred)
  return paint
}
