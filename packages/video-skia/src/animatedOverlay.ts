import { animatedFrameResourceId } from '@pictor-sdk/video-core'
import type { AnimatedFrameSchedule, Micros } from '@pictor-sdk/video-core'
import type { SkCanvas, SkImage } from '@shopify/react-native-skia'

/** `ColorType.RGBA_8888`; numeric so tests import no native runtime. */
const RGBA_8888 = 4
/** `AlphaType.Premul`; the bytes Skia holds are already premultiplied. */
const PREMUL = 2
import type {
  OverlayExportContext,
  OverlayExportPreparation,
  OverlayExportResource,
  OverlayMeasurement,
  OverlayRasterSink,
  OverlayRenderer,
} from './overlays'

/**
 * Animated-image overlays: one raster resource per distinct frame.
 *
 * The resolver chooses the frame; this renderer only draws the resource it was
 * handed. That is deliberate. If the renderer chose a frame from `context.timeUs`
 * while the scene had already named one, preview and export could disagree and
 * nothing in either would notice.
 *
 * Every frame is a real decoded `SkImage`. The export path reads its pixels once
 * per distinct frame and stages one sidecar each, so a five-second clip does not
 * encode the same loop dozens of times.
 *
 * @experimental
 */

/** A decoded animation plus the schedule that indexes it. @experimental */
export interface DecodedAnimatedImage {
  schedule: AnimatedFrameSchedule
  frames: readonly SkImage[]
  /** Intrinsic pixel size of every frame. */
  width: number
  height: number
}

/** What one frame's opaque export resource is. @experimental */
export interface AnimatedFrameResource {
  image: SkImage
  /** Logical size in project units. */
  size: { width: number; height: number }
  frameIndex: number
  schedule: AnimatedFrameSchedule
}

/** Build the resource table a scene names, keyed by `overlayId#fN`. @experimental */
export function animatedFrameResources(
  overlayId: string,
  decoded: DecodedAnimatedImage,
  size: { width: number; height: number },
): Record<string, AnimatedFrameResource> {
  const table: Record<string, AnimatedFrameResource> = {}
  decoded.frames.forEach((image, frameIndex) => {
    table[animatedFrameResourceId(overlayId, frameIndex)] = {
      image,
      size,
      frameIndex,
      schedule: decoded.schedule,
    }
  })
  return table
}

/** @experimental */
export interface AnimatedOverlayRendererOptions {
  /** Where export rasters are staged. Required for `prepareExport`. */
  rasterSink?: OverlayRasterSink
  /**
   * Read one frame's RGBA bytes. Injected for tests; production omits it and
   * calls `SkImage.readPixels`.
   */
  readPixels?: (image: SkImage, width: number, height: number) => Uint8Array | null
  /** Overlay types claimed. Defaults to `['sticker']`. */
  types?: readonly string[]
}

/** @experimental */
export type AnimatedOverlayRenderer = OverlayRenderer & {
  types: readonly string[]
}

function frameResource(resource: unknown): AnimatedFrameResource | null {
  'worklet'
  if (!resource || typeof resource !== 'object') return null
  const candidate = resource as Partial<AnimatedFrameResource>
  if (!candidate.image || !candidate.size) return null
  if (!(candidate.size.width > 0) || !(candidate.size.height > 0)) return null
  return candidate as AnimatedFrameResource
}

/**
 * A renderer for a decoded animated sticker.
 *
 * `measure` is the size supplied with the frame resource. `draw` draws the one
 * frame the scene named. `prepareExport` stages that frame once, at no more than
 * its intrinsic pixel size, and refuses rather than upsampling.
 *
 * @experimental
 */
export function createAnimatedImageOverlayRenderer(
  options: AnimatedOverlayRendererOptions = {},
): AnimatedOverlayRenderer {
  const types = options.types ?? ['sticker']

  function measure(
    _overlayId: string,
    resource: unknown,
    _context: { projectSize: { width: number; height: number }; timeUs: Micros },
  ): OverlayMeasurement {
    'worklet'
    const frame = frameResource(resource)
    if (!frame) return { status: 'invalid', reason: 'the frame resource is not decoded' }
    return { status: 'ready', size: frame.size }
  }

  return {
    types,
    measure,
    draw(
      canvas: SkCanvas,
      _overlayId: string,
      resource: unknown,
      size: { width: number; height: number },
      _context: { projectSize: { width: number; height: number }; timeUs: Micros },
    ): void {
      'worklet'
      const frame = frameResource(resource)
      if (!frame) return
      canvas.drawImageRectOptions(
        frame.image,
        { x: 0, y: 0, width: frame.image.width(), height: frame.image.height() },
        { x: 0, y: 0, width: size.width, height: size.height },
        1,
        0,
        null,
      )
    },
    estimateExportBytes(
      _overlayId: string,
      resource: unknown,
      context: OverlayExportContext,
    ): number | null {
      const frame = frameResource(resource)
      if (!frame || !(context.rasterScale > 0)) return null
      const { width, height } = exportRasterSize(frame, context.rasterScale)
      return width * height * 4
    },
    prepareExport(
      overlayId: string,
      resource: unknown,
      context: OverlayExportContext,
    ): OverlayExportPreparation {
      const frame = frameResource(resource)
      if (!frame) return { status: 'invalid', reason: 'the frame resource is not decoded' }
      const sink = options.rasterSink
      if (!sink) return { status: 'invalid', reason: 'no rasterSink was supplied' }
      const { width, height, scale } = exportRasterSize(frame, context.rasterScale)
      if (width <= 0 || height <= 0) {
        return { status: 'invalid', reason: 'the frame rasterises to nothing' }
      }
      const pixels = options.readPixels
        ? options.readPixels(frame.image, width, height)
        : (frame.image.readPixels(0, 0, {
            width,
            height,
            colorType: RGBA_8888 as never,
            alphaType: PREMUL as never,
          }) as Uint8Array | null)
      if (!pixels) return { status: 'invalid', reason: 'readPixels returned nothing' }
      const expected = width * height * 4
      if (pixels.length !== expected) {
        return {
          status: 'invalid',
          reason: `readPixels returned ${pixels.length} bytes, not ${expected}`,
        }
      }
      try {
        const staged = sink.stage(pixels, {
          overlayId,
          resourceId: context.resourceId,
          rasterWidth: width,
          rasterHeight: height,
        })
        const out: OverlayExportResource = {
          overlayId,
          resourceId: context.resourceId,
          size: frame.size,
          rasterBounds: { x: 0, y: 0, width: frame.size.width, height: frame.size.height },
          rasterScale: scale,
          rasterWidth: width,
          rasterHeight: height,
          format: 'rgba8888',
          premultiplied: true,
          colorSpace: 'srgb',
          file: staged.file,
          byteLength: staged.byteLength,
          checksum: staged.checksum,
        }
        return { status: 'ready', resource: out }
      } catch (error) {
        return { status: 'invalid', reason: `staging '${overlayId}' failed: ${String(error)}` }
      }
    },
  }
}

/**
 * Raster size for one frame, never larger than the frame's own pixels.
 *
 * The export scale is the requested output density; the intrinsic ratio caps it,
 * so a 256 px sticker placed over a 1080 px project is decoded at 256 px rather
 * than stretched and resampled up.
 */
function exportRasterSize(
  frame: AnimatedFrameResource,
  rasterScale: number,
): { width: number; height: number; scale: number } {
  const intrinsicWidth = frame.image.width()
  const intrinsicHeight = frame.image.height()
  const maxScale = Math.min(
    intrinsicWidth / frame.size.width,
    intrinsicHeight / frame.size.height,
  )
  const scale = Math.max(0, Math.min(rasterScale, maxScale))
  return {
    width: Math.max(0, Math.round(frame.size.width * scale)),
    height: Math.max(0, Math.round(frame.size.height * scale)),
    scale,
  }
}
