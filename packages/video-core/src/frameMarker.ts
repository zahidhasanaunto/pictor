/**
 * A frame's own index, written into its pixels.
 *
 * ## Why the pixels
 *
 * Every instrument so far has asked the metadata which frame was on screen, and
 * the metadata turned out not to answer that question. `SurfaceTexture`
 * reported ~175,110,822,173 us on this device — 48.6 hours of uptime, which is
 * `System.nanoTime()` rather than media time. An attribution built on it
 * charged 23 to 25 instants to promotion when the evidence could not separate
 * promotion from acquisition at all.
 *
 * So the identifier travels in the picture. A band of high-contrast blocks
 * across the top of every source frame spells out that frame's index, and it
 * survives decode, scaling and composition because it is what is being decoded,
 * scaled and composed. Reading it out of a ring slot says which frame's pixels
 * are in that slot; reading it out of the submitted picture says which frame
 * was shown. Neither reading depends on a timestamp.
 *
 * ## The band
 *
 * Fourteen blocks. The first two are references — white, then black — and the
 * remaining twelve are the index, most significant bit first, so 0 to 4095.
 *
 * The references are the point of the design. A codec shifts levels, a scaler
 * blurs edges and a composition may apply colour management; a fixed threshold
 * at 128 would decide those shifts were data. Carrying white and black in every
 * frame makes the threshold relative to that frame, and their separation is
 * itself the measurement of whether the band arrived legible at all.
 *
 * Coordinates are normalised, as every spatial value in this codebase is, so
 * the same band is read out of a 540x960 decode and a 1080x1920 slot with the
 * same call.
 *
 * @experimental
 */

/** @experimental */
export const FRAME_MARKER = {
  /** Reference blocks: white, then black. */
  referenceBlocks: 2,
  /** Index bits, most significant first. */
  indexBits: 12,
  /** Left edge of the band, in 0..1 of width. */
  originX: 0.02,
  /** Top edge, in 0..1 of height. */
  originY: 0.02,
  /** One block's width, in 0..1 of width. */
  blockWidth: 0.06,
  /** The band's height, in 0..1 of height. */
  blockHeight: 0.05,
} as const

/** Blocks in the band, references included. @experimental */
export const FRAME_MARKER_BLOCKS = FRAME_MARKER.referenceBlocks + FRAME_MARKER.indexBits

/** Indices the band can carry: 0 to this, exclusive. @experimental */
export const FRAME_MARKER_RANGE = 2 ** FRAME_MARKER.indexBits

/**
 * How far apart the two references must land to trust anything between them.
 *
 * Below this the band did not survive — too dark, too washed out, or not in
 * frame — and the honest answer is that identity is unknown. It is not a
 * quality threshold that can be lowered to make a run pass.
 */
const MIN_SEPARATION = 60

/**
 * How far a data block must sit from the midpoint, as a fraction of separation.
 *
 * A block inside this band is ambiguous. Reading it as the nearer level would
 * be a guess, and a guess that silently becomes an identity is exactly the
 * failure the pixel path exists to avoid.
 */
const DECISION_MARGIN = 0.25

/** The band's blocks for one index: true is white. @experimental */
export function encodeFrameMarker(index: number): boolean[] {
  if (!Number.isInteger(index) || index < 0 || index >= FRAME_MARKER_RANGE) {
    throw new Error(`frame marker index out of range: ${index}`)
  }
  const blocks: boolean[] = [true, false]
  for (let bit = FRAME_MARKER.indexBits - 1; bit >= 0; bit -= 1) {
    blocks.push((index & (1 << bit)) !== 0)
  }
  return blocks
}

/** @experimental */
export interface MarkerRegion {
  x: number
  y: number
  width: number
  height: number
}

/**
 * The band's pixel rectangle at a given size.
 *
 * Read back exactly this and nothing else: the whole point of a small band in a
 * known place is that identity costs one narrow strip rather than a frame.
 *
 * @experimental
 */
export function frameMarkerRegion(widthPx: number, heightPx: number): MarkerRegion {
  'worklet'
  const blockW = Math.max(1, Math.floor(FRAME_MARKER.blockWidth * widthPx))
  return {
    x: Math.max(0, Math.floor(FRAME_MARKER.originX * widthPx)),
    y: Math.max(0, Math.floor(FRAME_MARKER.originY * heightPx)),
    width: blockW * FRAME_MARKER_BLOCKS,
    height: Math.max(1, Math.floor(FRAME_MARKER.blockHeight * heightPx)),
  }
}

/**
 * The rest of the frame, which is what parity is measured against.
 *
 * The band says *which* frame arrived; it says nothing about whether the
 * picture was rendered correctly. So the generated frame also carries content
 * that is a known function of its index — a background level that cycles, and a
 * white bar that walks down the frame — and parity compares the submitted
 * picture against the content the band's own index names.
 *
 * That separation is the point. A picture that is temporally early but rendered
 * perfectly, and a picture of the right frame rendered upside down, are
 * different defects, and a single "wrong frame" count cannot tell them apart.
 *
 * Normalised, so one definition serves the 540x960 source and the 1080x1920
 * slot. The generator writes these values and the decoder reads them, so they
 * cannot drift apart.
 *
 * @experimental
 */
export const MARKER_FRAME = {
  /** `base + (index * step) % cycle`, so the level moves every frame. */
  backgroundBase: 40,
  backgroundStep: 3,
  backgroundCycle: 120,
  /** The walking bar's level and its thickness in 0..1 of height. */
  barLevel: 230,
  barThickness: 6 / 960,
} as const

/** @experimental */
export interface MarkerFrameContent {
  /** Grey level everywhere the bar and the band are not. */
  background: number
  /** The bar's top and bottom, in 0..1 of height. */
  barTop: number
  barBottom: number
}

/**
 * What frame `index` of a clip of `frames` frames should look like.
 *
 * @experimental
 */
export function markerFrameContent(index: number, frames: number): MarkerFrameContent {
  'worklet'
  const barTop = frames > 0 ? index / frames : 0
  return {
    background:
      MARKER_FRAME.backgroundBase +
      ((index * MARKER_FRAME.backgroundStep) % MARKER_FRAME.backgroundCycle),
    barTop,
    barBottom: barTop + MARKER_FRAME.barThickness,
  }
}

/** @experimental */
export interface MarkerColumnReading {
  /** The most common level down the column: the background. */
  background: number
  /** Where the bar was found, in 0..1 of height, or -1. */
  barTop: number
  barBottom: number
}

/**
 * Read a narrow full-height column of the picture.
 *
 * One column carries both halves of parity: the background level is the colour
 * check, and where the bar sits is the geometry check — a flipped, offset or
 * mis-scaled picture moves it, and a picture that is simply the wrong frame
 * moves it by a predictable amount the caller can compare against
 * {@link markerFrameContent}.
 *
 * @experimental
 */
export function decodeMarkerColumn(
  pixels: ArrayLike<number>,
  widthPx: number,
  heightPx: number,
): MarkerColumnReading {
  'worklet'
  if (widthPx < 1 || heightPx < 1 || pixels.length < widthPx * heightPx * 4) {
    return { background: -1, barTop: -1, barBottom: -1 }
  }
  const rows: number[] = []
  for (let y = 0; y < heightPx; y += 1) {
    let total = 0
    for (let x = 0; x < widthPx; x += 1) {
      const p = (y * widthPx + x) * 4
      total += (pixels[p]! + pixels[p + 1]! + pixels[p + 2]!) / 3
    }
    rows.push(total / widthPx)
  }
  /*
    The median row, not the mean.

    The bar and the band are a small minority of rows but far from the
    background level, and a mean would be dragged by both. The median is the
    background as long as they stay a minority, which the fixture guarantees.
  */
  const sorted = [...rows].sort((a, b) => a - b)
  const background = sorted[Math.floor(sorted.length / 2)]!

  // The bar is the run of rows well above background. Its brightest row anchors
  // the search so a soft scaled edge does not widen it indefinitely.
  const threshold = background + (MARKER_FRAME.barLevel - background) / 2
  let first = -1
  let last = -1
  for (let y = 0; y < heightPx; y += 1) {
    // The band lives in the top few per cent and is also bright; skip it.
    if (y < FRAME_MARKER.originY * heightPx + FRAME_MARKER.blockHeight * heightPx) continue
    if (rows[y]! >= threshold) {
      if (first < 0) first = y
      last = y
    }
  }
  return {
    background: Math.round(background),
    barTop: first < 0 ? -1 : first / heightPx,
    barBottom: last < 0 ? -1 : (last + 1) / heightPx,
  }
}

/** @experimental */
export interface MarkerParity {
  /** Background level error, 0..255. Rendering colour. */
  levelDelta: number
  /** Bar position error, in 0..1 of height. Rendering geometry. */
  barDelta: number
  /** False when the column carried nothing to compare. */
  ok: boolean
}

/**
 * How far the submitted picture is from the frame its own band names.
 *
 * The separation the preview contract rests on. Temporal selection asks whether
 * the right frame was chosen; this asks whether the frame that *was* chosen was
 * drawn correctly — right colours, right orientation, right scale. A picture
 * one source frame early and perfectly rendered passes this and fails that; a
 * picture of exactly the named frame drawn upside down does the reverse.
 *
 * Both errors are against the index the band carries, not against the index the
 * rule wanted, which is what keeps the two questions apart.
 *
 * @experimental
 */
export function markerParity(
  reading: MarkerColumnReading,
  index: number,
  frames: number,
): MarkerParity {
  'worklet'
  if (index < 0 || reading.background < 0 || reading.barTop < 0) {
    return { levelDelta: -1, barDelta: -1, ok: false }
  }
  const expected = markerFrameContent(index, frames)
  return {
    levelDelta: Math.abs(reading.background - expected.background),
    barDelta: Math.abs(reading.barTop - expected.barTop),
    ok: true,
  }
}

/** Why a band could not be read. @experimental */
export type MarkerFailure =
  /** The region handed in was not the shape a band occupies. */
  | 'malformed'
  /** The references did not separate: the band did not survive to this point. */
  | 'illegible'
  /** A data block sat too near the midpoint to call. */
  | 'ambiguous'

/** @experimental */
export interface MarkerReading {
  /** The frame index, or -1 when it could not be read. */
  index: number
  /** Distance between the white and black references, 0..255. */
  separation: number
  /**
   * Why there is no index.
   *
   * Present whenever `index` is -1 and absent otherwise. A reading without an
   * index is a reading that must be reported as unverified, never folded into
   * the nearest plausible answer.
   */
  failure?: MarkerFailure
}

/**
 * Read the band out of a region of RGBA pixels.
 *
 * Pure, so the decision rule is tested in Node against synthesised bands rather
 * than inferred from what a device happened to produce. Marked `worklet` so the
 * same tested function runs on the UI runtime that holds the pixels; that is a
 * directive, not an import, and this package still runs in plain Node.
 *
 * @experimental
 */
export function decodeFrameMarker(
  pixels: ArrayLike<number>,
  regionWidthPx: number,
  regionHeightPx: number,
): MarkerReading {
  'worklet'
  const blockW = Math.floor(regionWidthPx / FRAME_MARKER_BLOCKS)
  if (
    blockW < 1 ||
    regionHeightPx < 1 ||
    pixels.length < regionWidthPx * regionHeightPx * 4
  ) {
    return { index: -1, separation: 0, failure: 'malformed' }
  }

  /*
    The middle half of each block, not its centre pixel.

    A single pixel is one scaler artefact away from being wrong, and the edges
    belong to whichever neighbour the filter borrowed from. Averaging the middle
    half keeps the sample inside the block at any plausible scale.
  */
  const levels: number[] = []
  for (let block = 0; block < FRAME_MARKER_BLOCKS; block += 1) {
    const x0 = block * blockW + Math.floor(blockW / 4)
    const x1 = Math.max(x0 + 1, block * blockW + blockW - Math.floor(blockW / 4))
    const y0 = Math.floor(regionHeightPx / 4)
    const y1 = Math.max(y0 + 1, regionHeightPx - Math.floor(regionHeightPx / 4))
    let total = 0
    let count = 0
    for (let y = y0; y < y1; y += 1) {
      for (let x = x0; x < x1; x += 1) {
        const p = (y * regionWidthPx + x) * 4
        // Grey blocks, so the three channels agree and their mean is the level.
        total += (pixels[p]! + pixels[p + 1]! + pixels[p + 2]!) / 3
        count += 1
      }
    }
    levels.push(count > 0 ? total / count : 0)
  }

  const white = levels[0]!
  const black = levels[1]!
  const separation = Math.round(white - black)
  if (separation < MIN_SEPARATION) return { index: -1, separation, failure: 'illegible' }

  const midpoint = (white + black) / 2
  const margin = (white - black) * DECISION_MARGIN
  let index = 0
  for (let bit = 0; bit < FRAME_MARKER.indexBits; bit += 1) {
    const level = levels[FRAME_MARKER.referenceBlocks + bit]!
    if (Math.abs(level - midpoint) < margin) {
      return { index: -1, separation, failure: 'ambiguous' }
    }
    index = (index << 1) | (level > midpoint ? 1 : 0)
  }
  return { index, separation }
}
