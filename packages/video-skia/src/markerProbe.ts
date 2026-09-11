import { AlphaType, ColorType, decodeFrameMarker, frameMarkerRegion } from './markerImports'
import type { SkImage } from '@shopify/react-native-skia'

/**
 * Which frame's pixels are actually here.
 *
 * ## Why a readback at all
 *
 * Because every other instrument reports metadata, and the metadata was wrong.
 * `SurfaceTexture.getTimestamp()` on this device returns `System.nanoTime()`,
 * not media time, which meant an attribution that charged 23 to 25 output
 * instants to promotion could not in fact tell promotion from acquisition. A
 * band of blocks in the picture is not a timestamp: reading it says which
 * frame's pixels are in this storage, and nothing about that reading depends on
 * the association being tested.
 *
 * ## The cost, stated
 *
 * `readPixels` on a GPU-backed image is a synchronous read, which stalls the
 * pipeline until the draw that produced it has completed. That is why it is
 * passed in as a flag rather than left on: with the probe enabled, frame times
 * are the probe's, not the path's, and no timing gate may be read from a run
 * that had it on.
 *
 * Only the band is read — a strip of about 6% of the height — so the stall is
 * one narrow transfer rather than a frame.
 *
 * @experimental
 */

/** @experimental */
export interface SlotMarker {
  /** The frame index in these pixels, or -1 when it could not be read. */
  index: number
  /** Reference separation, 0..255. How legible the band was. */
  separation: number
  /** Why there is no index; empty when there is one. */
  failure: string
}

/** @experimental */
export const UNREAD_MARKER: SlotMarker = { index: -1, separation: 0, failure: 'unread' }

/**
 * Read the band out of an image.
 *
 * Returns `unread` when the probe is off, which is distinct from `illegible`:
 * one is a measurement not taken, the other a measurement that failed. Folding
 * them together would let a disabled probe read as a clean run.
 *
 * @experimental
 */
export function readSlotMarker(
  image: SkImage | null,
  widthPx: number,
  heightPx: number,
  enabled: boolean,
): SlotMarker {
  'worklet'
  if (!enabled) return { index: -1, separation: 0, failure: 'unread' }
  if (image === null) return { index: -1, separation: 0, failure: 'malformed' }
  const region = frameMarkerRegion(widthPx, heightPx)
  const pixels = image.readPixels(region.x, region.y, {
    width: region.width,
    height: region.height,
    colorType: ColorType.RGBA_8888,
    alphaType: AlphaType.Unpremul,
  })
  if (pixels === null) return { index: -1, separation: 0, failure: 'malformed' }
  const reading = decodeFrameMarker(pixels, region.width, region.height)
  return {
    index: reading.index,
    separation: reading.separation,
    failure: reading.failure === undefined ? '' : reading.failure,
  }
}
