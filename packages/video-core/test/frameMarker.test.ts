import { describe, expect, it } from 'vitest'
import {
  decodeFrameMarker,
  encodeFrameMarker,
  frameMarkerRegion,
  FRAME_MARKER_BLOCKS,
  FRAME_MARKER_RANGE,
} from '../src/frameMarker'

/** A band as pixels, at a chosen block size and chosen white/black levels. */
function paint(
  index: number,
  blockW: number,
  height: number,
  white = 255,
  black = 0,
  noise = 0,
): { pixels: Uint8Array; width: number; height: number } {
  const blocks = encodeFrameMarker(index)
  const width = blockW * FRAME_MARKER_BLOCKS
  const pixels = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const block = Math.min(FRAME_MARKER_BLOCKS - 1, Math.floor(x / blockW))
      // Deterministic ripple, so a "noisy" band is still the same band twice.
      const wobble = noise === 0 ? 0 : ((x * 7 + y * 13) % (2 * noise)) - noise
      const level = Math.max(0, Math.min(255, (blocks[block]! ? white : black) + wobble))
      const p = (y * width + x) * 4
      pixels[p] = level
      pixels[p + 1] = level
      pixels[p + 2] = level
      pixels[p + 3] = 255
    }
  }
  return { pixels, width, height }
}

describe('frame marker', () => {
  it('round-trips every index it claims to carry', () => {
    for (const index of [0, 1, 2, 42, 179, 1000, FRAME_MARKER_RANGE - 1]) {
      const band = paint(index, 32, 48)
      expect(decodeFrameMarker(band.pixels, band.width, band.height).index).toBe(index)
    }
  })

  it('refuses an index it cannot carry', () => {
    expect(() => encodeFrameMarker(FRAME_MARKER_RANGE)).toThrow()
    expect(() => encodeFrameMarker(-1)).toThrow()
    expect(() => encodeFrameMarker(1.5)).toThrow()
  })

  it('reads through a shifted, compressed range', () => {
    /*
      What a codec does: black lifts, white drops, and nothing is where the
      encoder put it. The references move with the data, so the threshold does
      too — which is the whole reason they are in the band.
    */
    const band = paint(2748, 24, 40, 200, 40, 6)
    expect(decodeFrameMarker(band.pixels, band.width, band.height).index).toBe(2748)
  })

  it('reports illegible rather than guessing when the band did not survive', () => {
    const band = paint(123, 24, 40, 130, 120)
    const reading = decodeFrameMarker(band.pixels, band.width, band.height)
    expect(reading.index).toBe(-1)
    expect(reading.failure).toBe('illegible')
  })

  it('reports ambiguous when a block sits on the fence', () => {
    // One data block driven to the midpoint: unreadable, and it must say so
    // rather than fall to the nearer side.
    const band = paint(0, 24, 40)
    const blockW = 24
    const target = 2 // first data block
    for (let y = 0; y < band.height; y += 1) {
      for (let x = target * blockW; x < (target + 1) * blockW; x += 1) {
        const p = (y * band.width + x) * 4
        band.pixels[p] = 128
        band.pixels[p + 1] = 128
        band.pixels[p + 2] = 128
      }
    }
    const reading = decodeFrameMarker(band.pixels, band.width, band.height)
    expect(reading.index).toBe(-1)
    expect(reading.failure).toBe('ambiguous')
  })

  it('reports malformed rather than reading past the buffer', () => {
    const reading = decodeFrameMarker(new Uint8Array(16), 400, 40)
    expect(reading.index).toBe(-1)
    expect(reading.failure).toBe('malformed')
  })

  it('puts the band in the same place at any resolution', () => {
    const small = frameMarkerRegion(540, 960)
    const large = frameMarkerRegion(1080, 1920)
    // The same normalised place, to within the pixel each size rounds to.
    expect(Math.abs(large.x / 1080 - small.x / 540)).toBeLessThan(1 / 540)
    expect(large.width).toBe(small.width * 2)
    // Whole blocks, or the decoder's block arithmetic drifts across the band.
    expect(small.width % FRAME_MARKER_BLOCKS).toBe(0)
    expect(large.width % FRAME_MARKER_BLOCKS).toBe(0)
    // Inside the frame at the smallest size used here.
    expect(small.x + small.width).toBeLessThanOrEqual(540)
  })

  it('never reports a confident index it did not read', () => {
    // Every failure carries a reason and no index; every success carries an
    // index and no reason. Nothing in between.
    const cases = [
      paint(7, 24, 40),
      paint(7, 24, 40, 130, 120),
      { pixels: new Uint8Array(16), width: 400, height: 40 },
    ]
    for (const band of cases) {
      const reading = decodeFrameMarker(band.pixels, band.width, band.height)
      expect(reading.index === -1).toBe(reading.failure !== undefined)
    }
  })
})
