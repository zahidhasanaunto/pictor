import {
  AlphaType,
  ColorType,
  decodeFrameMarker,
  decodeMarkerColumn,
  frameMarkerRegion,
  markerParity,
} from './markerImports'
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
  /**
   * How far this picture is from the frame its own band names.
   *
   * Rendering, not selection: background level error and bar-position error
   * against the content {@link markerFrameContent} defines for *this* index.
   * A frame that arrived at the wrong instant but was drawn correctly scores
   * zero here, which is what separates the two questions. -1 when not measured.
   */
  levelDelta: number
  barDelta: number
}

/** @experimental */
export const UNREAD_MARKER: SlotMarker = {
  index: -1,
  separation: 0,
  failure: 'unread',
  levelDelta: -1,
  barDelta: -1,
}

/**
 * How wide a column parity reads.
 *
 * Eight pixels, full height. Wide enough that a scaler's ringing averages out
 * and narrow enough that the transfer is tens of kilobytes rather than a frame.
 */
const PARITY_COLUMN_PX = 8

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
  /**
   * The source's frame count, for parity. Zero skips the second readback.
   *
   * Parity needs to know how long the clip is, because the bar's position is
   * the index over the total. A caller that does not know is better off not
   * measuring than measuring against a guess.
   */
  sourceFrames = 0,
): SlotMarker {
  'worklet'
  if (!enabled) {
    return { index: -1, separation: 0, failure: 'unread', levelDelta: -1, barDelta: -1 }
  }
  if (image === null) {
    return { index: -1, separation: 0, failure: 'malformed', levelDelta: -1, barDelta: -1 }
  }
  const region = frameMarkerRegion(widthPx, heightPx)
  const pixels = image.readPixels(region.x, region.y, {
    width: region.width,
    height: region.height,
    colorType: ColorType.RGBA_8888,
    alphaType: AlphaType.Unpremul,
  })
  if (pixels === null) {
    return { index: -1, separation: 0, failure: 'malformed', levelDelta: -1, barDelta: -1 }
  }
  const reading = decodeFrameMarker(pixels, region.width, region.height)

  /*
    A second, taller read, and only when there is an index to measure against.

    Parity is scored against the frame the band names, so without a band there
    is nothing to compare and the transfer would be wasted. The column is taken
    from the middle of the picture, away from the band and from whatever
    letterboxing the edges carry.
  */
  let levelDelta = -1
  let barDelta = -1
  if (reading.index >= 0 && sourceFrames > 0) {
    const column = image.readPixels(Math.floor(widthPx / 2), 0, {
      width: PARITY_COLUMN_PX,
      height: heightPx,
      colorType: ColorType.RGBA_8888,
      alphaType: AlphaType.Unpremul,
    })
    if (column !== null) {
      const parity = markerParity(
        decodeMarkerColumn(column, PARITY_COLUMN_PX, heightPx),
        reading.index,
        sourceFrames,
      )
      if (parity.ok) {
        levelDelta = parity.levelDelta
        barDelta = parity.barDelta
      }
    }
  }

  return {
    index: reading.index,
    separation: reading.separation,
    failure: reading.failure === undefined ? '' : reading.failure,
    levelDelta,
    barDelta,
  }
}
