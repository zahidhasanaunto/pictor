import { type EditorDocument } from '@pictor-sdk/core'
import { AlphaType, ColorType, drawAsImage } from '@shopify/react-native-skia'
import { type SkiaRenderer } from './renderer'

/**
 * Eyedropper: read the rendered pixel color at a normalized document point.
 * Renders through the SAME single render path (no chrome, isExport-like)
 * at a small scale and reads one pixel from the snapshot.
 */
export async function samplePixelColor(
  renderer: SkiaRenderer,
  doc: EditorDocument,
  point: { x: number; y: number },
  sampleScale = 0.25,
): Promise<string | null> {
  const width = Math.max(1, Math.round(doc.size.width * sampleScale))
  const height = Math.max(1, Math.round(doc.size.height * sampleScale))
  const element = renderer.renderDocument(doc, { scale: sampleScale, isExport: true })
  const image = await drawAsImage(element as never, { width, height })
  if (!image) return null
  const x = Math.min(width - 1, Math.max(0, Math.round(point.x * width)))
  const y = Math.min(height - 1, Math.max(0, Math.round(point.y * height)))
  const pixels = image.readPixels(x, y, {
    width: 1,
    height: 1,
    colorType: ColorType.RGBA_8888,
    alphaType: AlphaType.Unpremul,
  })
  if (!pixels) return null
  const toByte = (v: number) => Math.round(pixels instanceof Float32Array ? v * 255 : v)
  const [r, g, b] = [toByte(pixels[0] as number), toByte(pixels[1] as number), toByte(pixels[2] as number)]
  const hex = (v: number) => v.toString(16).padStart(2, '0')
  return `#${hex(r)}${hex(g)}${hex(b)}`
}
