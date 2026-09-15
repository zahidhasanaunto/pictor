import {
  geometryMatrix,
  IDENTITY_3,
  type ImageLayerData,
  type LutDefinition,
} from '@pictor-sdk/core'
import { Group, Image as SkiaImage, Rect } from '@shopify/react-native-skia'
import React from 'react'
import { imageSourceTransform } from '../math/cropSource'
import { placeLayer } from '../math/layout'
import { snapImagePlacement } from '../math/pixelSnap'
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
  const p = snapImagePlacement(placeLayer(layer, natural, document), ctx.scale * (ctx.pixelRatio ?? 1), data.pixelSnap === true)
  if (p.width <= 0 || p.height <= 0) return null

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

  /*
    Where the crop window sits, and what may replace it for a preview.

    `imageSourceTransform` is the only place this arithmetic exists — a host
    driving a live crop calls the same function from a worklet, so the preview
    it shows and the picture this draws after the commit are the same geometry
    rather than two transcriptions of it.

    The override replaces only the *source* placement. The layer's box, its
    clip, its colour pipeline and its position in the layer order all stay
    exactly as the committed document says, which is what keeps a cell's bounds
    fixed and its photo underneath the overlays while the crop moves.
  */
  const snapped =
    data.pixelSnap === true && p.rotation === 0 && p.ax === 0.5 && p.ay === 0.5
  const committedSource = imageSourceTransform(crop, intrinsic, p, snapped)
  const sourceTransform = ctx.previewCrop ?? committedSource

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

  // Straighten and both perspective axes are one geometric family with one
  // cover calculation — the decision the research pass supported, after
  // measuring that the reference drives all three from a single control. For a
  // pure rotation this reproduces `straightenCoverScale` exactly (asserted in
  // straighten.test.ts), so no already-straightened document renders
  // differently.
  const geometry = geometryMatrix(data.perspective, data.straighten, p.width, p.height)
  const source = (
    <Group transform={sourceTransform}>
      <SkiaImage
        image={image}
        x={0}
        y={0}
        width={intrinsic.width}
        height={intrinsic.height}
        fit="fill"
      />
    </Group>
  )

  const content = (
    <Group clip={{ x: 0, y: 0, width: p.width, height: p.height }}>
      {geometry === IDENTITY_3 ? (
        // Untouched geometry adds no group at all, so "zero is a no-op" holds
        // in the scene graph and not only in the arithmetic.
        source
      ) : (
        <Group
          // Row-major, which is what Skia's own SkMatrix layout is; `origin`
          // makes Skia apply it about the layer centre.
          matrix={geometry as unknown as number[]}
          origin={{ x: p.width / 2, y: p.height / 2 }}
        >
          {source}
        </Group>
      )}
    </Group>
  )

  return (
    <Group key={layer.id} transform={outerTransform}>
      {filter ? <Group layer={pipelinePaint(filter)}>{content}</Group> : content}
    </Group>
  )
}
