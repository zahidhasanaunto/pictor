import type { Rect, Size } from '@pictor-sdk/video-core'
import type { TextFillBox } from '@pictor-sdk/skia'
import type { SkParagraph } from '@shopify/react-native-skia'

/**
 * Turning a laid-out paragraph into a portable raster.
 *
 * The backend has no fonts. What crosses is pixels, and the only question that
 * matters here is **which** pixels: the paragraph box alone is not the extent of
 * what gets drawn.
 *
 * @experimental
 */

/** What the bleed sources are, in project units. @experimental */
export interface TextBleed {
  /** Half the stroke width; a stroke straddles the glyph outline. */
  strokeHalfWidth: number
  /** Shadow blur radius. */
  shadowBlur: number
  /** Shadow offset. */
  shadowDx: number
  shadowDy: number
}

/**
 * The rectangle everything this overlay draws fits inside.
 *
 * **Computed, never discovered.** Scanning the rendered bitmap for non-empty
 * pixels and cropping to that would change the raster's origin whenever the
 * text changed — the same overlay would sit somewhere slightly different after
 * an edit, for reasons invisible in the document. So the bounds come from the
 * things that draw: the paragraph box, the fill boxes (whose padding is already
 * baked into their own coordinates and may be negative), the stroke's outward
 * half-width, and the shadow's blur displaced by its offset.
 *
 * @experimental
 */
export function textVisualBounds(
  size: Size,
  fills: readonly TextFillBox[],
  bleed: TextBleed,
): Rect {
  let left = 0
  let top = 0
  let right = size.width
  let bottom = size.height

  for (let i = 0; i < fills.length; i += 1) {
    const box = fills[i]!
    if (box.x < left) left = box.x
    if (box.y < top) top = box.y
    if (box.x + box.width > right) right = box.x + box.width
    if (box.y + box.height > bottom) bottom = box.y + box.height
  }

  // A stroke is centred on the outline, so only half of it lies outside.
  const s = Math.max(0, bleed.strokeHalfWidth)
  left -= s
  top -= s
  right += s
  bottom += s

  if (bleed.shadowBlur > 0 || bleed.shadowDx !== 0 || bleed.shadowDy !== 0) {
    // The shadow is the glyph box displaced, then blurred in every direction.
    const blur = Math.max(0, bleed.shadowBlur)
    left = Math.min(left, 0 + bleed.shadowDx - blur)
    top = Math.min(top, 0 + bleed.shadowDy - blur)
    right = Math.max(right, size.width + bleed.shadowDx + blur)
    bottom = Math.max(bottom, size.height + bleed.shadowDy + blur)
  }

  return { x: left, y: top, width: right - left, height: bottom - top }
}

/** What a prepared text overlay must expose to be rasterised. @experimental */
export interface RasterisableText {
  paragraph: SkParagraph
  stroke: SkParagraph | null
  fills: readonly TextFillBox[]
  size: Size
}
