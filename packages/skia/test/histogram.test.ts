import { defaultLuxAnalyzer, luminancePercentile } from '@pictor-sdk/core'
import { describe, expect, it } from 'vitest'
import { luminanceHistogram, LUX_HISTOGRAM_BUCKETS } from '../src/math/histogram'

/** `count` opaque RGBA pixels of one grey level (0..255). */
function grey(level: number, count = 1): number[] {
  const out: number[] = []
  for (let i = 0; i < count; i++) out.push(level, level, level, 255)
  return out
}

describe('luminanceHistogram', () => {
  it('places a grey where its luminance says', () => {
    const h = luminanceHistogram(new Uint8Array(grey(255, 4)))
    expect(h[h.length - 1]).toBeGreaterThan(0)
    expect(h.slice(0, -1).every((v) => v === 0)).toBe(true)

    const black = luminanceHistogram(new Uint8Array(grey(0, 4)))
    expect(black[0]).toBeGreaterThan(0)
  })

  it('weights channels by Rec. 709 luma', () => {
    // Pure green is far brighter than pure blue under these weights.
    const green = luminanceHistogram(new Uint8Array([0, 255, 0, 255]))
    const blue = luminanceHistogram(new Uint8Array([0, 0, 255, 255]))
    expect(green.findIndex((v) => v > 0)).toBeGreaterThan(blue.findIndex((v) => v > 0))
  })

  it('reads float pixels on the same scale as byte pixels', () => {
    const bytes = luminanceHistogram(new Uint8Array(grey(128, 3)))
    const floats = luminanceHistogram(new Float32Array([
      128 / 255, 128 / 255, 128 / 255, 1,
      128 / 255, 128 / 255, 128 / 255, 1,
      128 / 255, 128 / 255, 128 / 255, 1,
    ]))
    expect(floats).toEqual(bytes)
  })

  it('skips fully transparent pixels', () => {
    // A transparent border must not read as a black region, or the analyzer
    // would propose a shadow lift for pixels nobody can see.
    const withBorder = luminanceHistogram(new Uint8Array([
      0, 0, 0, 0,
      0, 0, 0, 0,
      200, 200, 200, 255,
    ]))
    expect(withBorder[0]).toBe(0)
    // One opaque pixel contributes weight 1 — alpha is weight, on a 0..1 scale.
    expect(withBorder.reduce((a, b) => a + b, 0)).toBe(1)
  })

  it('ignores a trailing partial pixel rather than reading past the buffer', () => {
    expect(() => luminanceHistogram(new Uint8Array([255, 255, 255]))).not.toThrow()
    expect(luminanceHistogram(new Uint8Array([255, 255, 255])).every((v) => v === 0)).toBe(true)
  })

  it('has the documented bucket count by default', () => {
    expect(luminanceHistogram(new Uint8Array(grey(128))).length).toBe(LUX_HISTOGRAM_BUCKETS)
  })
})

describe('histogram feeding the analyzer', () => {
  it('reads a dark, crushed image as wanting a shadow lift', () => {
    // The flat probe from the research pass: a wedge compressed into 10..120.
    const pixels: number[] = []
    for (let step = 0; step < 16; step++) pixels.push(...grey(10 + step * 7, 8))
    const stats = { histogram: luminanceHistogram(new Uint8Array(pixels)) }

    expect(luminancePercentile(stats, 0.98)).toBeLessThan(0.6)
    const analysis = defaultLuxAnalyzer(stats)
    expect(analysis.brightnessLift).toBeGreaterThan(0)
    expect(analysis.contrastGain).toBeGreaterThan(0)
    expect(analysis.highlightRecovery).toBe(0)
  })

  it('reads a full-range image as wanting symmetric compression', () => {
    const pixels: number[] = []
    for (let step = 0; step < 16; step++) pixels.push(...grey(Math.round((step * 255) / 15), 8))
    const analysis = defaultLuxAnalyzer({ histogram: luminanceHistogram(new Uint8Array(pixels)) })
    // Near-symmetric, not exactly: a discrete 16-step wedge puts its median
    // one patch above 0.5, which tips a little of the lift into recovery.
    expect(Math.abs(analysis.shadowLift - analysis.highlightRecovery)).toBeLessThan(0.1)
    expect(analysis.shadowLift).toBeGreaterThan(0.1)
    // Nothing left to open, so the levels part stays out of the way.
    expect(analysis.contrastGain).toBeCloseTo(0, 1)
  })
})
