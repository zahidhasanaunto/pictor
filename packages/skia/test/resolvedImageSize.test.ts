import { describe, expect, it } from 'vitest'
import {
  preferResolvedSize,
  selectResolvedSize,
  type ResolvedSizeState,
} from '../src/math/imageSize'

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

describe('selectResolvedSize', () => {
  const A = { uri: 'a.jpg' }
  const B = { uri: 'b.jpg' }
  const LANDSCAPE = { width: 4000, height: 2250 }
  const PORTRAIT = { width: 2250, height: 4000 }

  it('returns the size when it belongs to the current source', () => {
    expect(selectResolvedSize({ source: A, size: LANDSCAPE }, A)).toEqual(LANDSCAPE)
  })

  it('switching sources drops the previous size immediately', () => {
    // the render that changes the source runs before any effect, so the stale
    // landscape aspect must not survive into B's geometry for even one frame
    expect(selectResolvedSize({ source: A, size: LANDSCAPE }, B)).toBeNull()
  })

  it('walks the whole A -> B handover', () => {
    // A resolves
    let state: ResolvedSizeState = { source: A, size: LANDSCAPE }
    expect(selectResolvedSize(state, A)).toEqual(LANDSCAPE)
    // the layer switches to B, which has not decoded yet
    expect(selectResolvedSize(state, B)).toBeNull()
    expect(preferResolvedSize(selectResolvedSize(state, B), PORTRAIT)).toEqual(PORTRAIT)
    // B resolves
    state = { source: B, size: PORTRAIT }
    expect(selectResolvedSize(state, B)).toEqual(PORTRAIT)
  })

  it('a late resolution from the abandoned source cannot replace the current one', () => {
    const state: ResolvedSizeState = { source: B, size: PORTRAIT }
    // A finishing after the switch would write {source: A, ...}; selecting for B
    // ignores it, so B keeps its own size
    expect(selectResolvedSize({ source: A, size: LANDSCAPE }, B)).toBeNull()
    expect(selectResolvedSize(state, B)).toEqual(PORTRAIT)
  })

  it('is null before anything resolves and for a null source', () => {
    expect(selectResolvedSize(null, A)).toBeNull()
    expect(selectResolvedSize({ source: A, size: LANDSCAPE }, null)).toBeNull()
  })

  it('distinguishes two sources that merely look alike', () => {
    // object identity is the key: a fresh object literal is a different source
    expect(selectResolvedSize({ source: A, size: LANDSCAPE }, { uri: 'a.jpg' })).toBeNull()
  })
})
