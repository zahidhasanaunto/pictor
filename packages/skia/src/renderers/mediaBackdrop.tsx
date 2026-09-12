import {
  mediaBackgroundFromProfile,
  type EditorDocument,
  type ImageLayerData,
  type MediaBackground,
  type Size,
} from '@pictor-sdk/core'
import { Group, Image as SkiaImage, Skia, TileMode, type SkPaint } from '@shopify/react-native-skia'
import React from 'react'
import {
  backgroundBlurSigma,
  backgroundColorMatrix,
  backgroundFillGeometry,
} from '../math/mediaBackground'
import { type AssetCache } from '../assets'
import { type EditorRegistry } from '@pictor-sdk/core'

/**
 * The derived media backdrop: a blurred, darkened, desaturated cover copy of
 * the base photo, filling the canvas wherever the photo itself does not.
 *
 * It is a **document background**, not part of the image layer, and it is drawn
 * as one — beside `renderBackground`, before any layer. That placement is what
 * makes it correct: the backdrop is a cover fill of the *canvas*, computed from
 * the photo's pixels alone, so it must not move when the photo moves. Rendering
 * it inside the layer put it under the live preview transform, which dragged it
 * around during a gesture and exposed bare canvas at the edges.
 *
 * It stays inside `renderDocument`, so it is in the export by construction
 * rather than being a preview-only effect.
 */
export function renderMediaBackdrop(
  doc: EditorDocument,
  registry: EditorRegistry,
  assets: AssetCache,
): React.ReactNode {
  const base = doc.layers[0]
  if (!base || base.type !== 'image') return null
  const background = mediaBackgroundFromProfile(registry.profile.interaction?.media)
  if (!background) return null

  const data = base.data as ImageLayerData
  const image = assets.resolve(data.source)
  if (!image) return null

  const intrinsic = { width: image.width(), height: image.height() }
  return (
    <Group layer={backdropPaint(background, doc.size)}>
      <SkiaImage image={image} {...backgroundFillGeometry(intrinsic, doc.size)} fit="fill" />
    </Group>
  )
}

/**
 * Blur + darken/desaturate composed into one saveLayer paint.
 *
 * Cached: the paint depends only on the profile's background settings and the
 * canvas size, neither of which changes while a gesture runs, so rebuilding
 * four Skia objects every frame was pure waste.
 */
const paintCache = new Map<string, SkPaint>()

function backdropPaint(background: MediaBackground, canvas: Size): SkPaint {
  const key = `${background.blur}|${background.darken}|${background.desaturate}|${canvas.width}x${canvas.height}`
  const cached = paintCache.get(key)
  if (cached) return cached

  const sigma = backgroundBlurSigma(background, canvas)
  const colorFilter = Skia.ColorFilter.MakeMatrix(
    backgroundColorMatrix(background.darken, background.desaturate),
  )
  const graded = Skia.ImageFilter.MakeColorFilter(colorFilter, null)
  const blurred =
    sigma > 0 ? Skia.ImageFilter.MakeBlur(sigma, sigma, TileMode.Clamp, graded) : graded
  const paint = Skia.Paint()
  paint.setImageFilter(blurred)
  paintCache.set(key, paint)
  return paint
}
