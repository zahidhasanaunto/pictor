import { describe, expect, it } from 'vitest'
import { preferResolvedSize } from '../src/math/imageSize'

/**
 * `ImageLayerData.intrinsic` is a hint, not a fact — a host that only has a
 * remote URL stores `0 × 0`. The renderer always draws with the decoded size,
 * so gesture geometry has to prefer the same number or the two disagree about
 * the aspect ratio.
 */
describe('preferResolvedSize', () => {
  it('prefers the decoded size, which is what the renderer draws with', () => {
    expect(preferResolvedSize({ width: 4000, height: 2250 }, { width: 10, height: 10 })).toEqual({
      width: 4000,
      height: 2250,
    })
  })

  it('falls back to the declared intrinsic while decoding is pending', () => {
    expect(preferResolvedSize(null, { width: 1080, height: 2400 })).toEqual({
      width: 1080,
      height: 2400,
    })
  })

  it('a remote source with no declared size still yields a usable size', () => {
    expect(preferResolvedSize(null, { width: 0, height: 0 })).toEqual({ width: 1, height: 1 })
  })

  it('the decoded size wins over a wrong declared one', () => {
    expect(preferResolvedSize({ width: 3000, height: 1000 }, { width: 100, height: 100 })).toEqual({
      width: 3000,
      height: 1000,
    })
  })

  it('ignores degenerate resolved sizes', () => {
    expect(preferResolvedSize({ width: 0, height: 0 }, { width: 800, height: 600 })).toEqual({
      width: 800,
      height: 600,
    })
  })

  it('an EXIF-rotated portrait decode overrides a landscape declaration', () => {
    // the decoder applies orientation; a host reading raw EXIF may not
    expect(preferResolvedSize({ width: 3024, height: 4032 }, { width: 4032, height: 3024 })).toEqual(
      { width: 3024, height: 4032 },
    )
  })
})
