import { describe, expect, it } from 'vitest'
import {
  cacheSize,
  createFrameCache,
  disposeAll,
  imageFor,
  type Disposable,
} from '../src/frameCache'

/** A stand-in for `SkImage` that records its own disposal. */
function fake(label: string) {
  const image = {
    label,
    disposals: 0,
    dispose() {
      image.disposals += 1
    },
  }
  return image
}

type Fake = ReturnType<typeof fake> & Disposable

const cacheOf = (session = 1) => createFrameCache<Fake>(session)

/** Imports one image per call, so re-imports are visible as distinct labels. */
function importer() {
  let n = 0
  return {
    get count() {
      return n
    },
    make: () => fake(`image-${(n += 1)}`) as Fake,
  }
}

describe('an address is imported once', () => {
  it('returns the same image for the same address', () => {
    const cache = cacheOf()
    const source = importer()
    const first = imageFor(cache, 1, '0xaa', source.make)
    const second = imageFor(cache, 1, '0xaa', source.make)
    expect(second).toBe(first)
    expect(source.count).toBe(1)
  })

  it('imports once per distinct address', () => {
    const cache = cacheOf()
    const source = importer()
    for (const key of ['0xaa', '0xbb', '0xcc', '0xaa', '0xbb']) {
      imageFor(cache, 1, key, source.make)
    }
    expect(source.count).toBe(3)
    expect(cacheSize(cache)).toBe(3)
  })

  it('stays bounded by live addresses however many frames are shown', () => {
    const cache = cacheOf()
    const source = importer()
    const pool = ['0x1', '0x2', '0x3', '0x4', '0x5', '0x6', '0x7', '0x8', '0x9']
    for (let frame = 0; frame < 9000; frame++) {
      imageFor(cache, 1, pool[frame % pool.length]!, source.make)
    }
    expect(cacheSize(cache)).toBe(9)
    expect(source.count).toBe(9)
  })
})

describe('a new session never reuses the previous session images', () => {
  it('discards an address the previous session used', () => {
    const cache = cacheOf(1)
    const source = importer()
    const stale = imageFor(cache, 1, '0xaa', source.make)
    const fresh = imageFor(cache, 2, '0xaa', source.make)
    expect(fresh).not.toBe(stale)
    expect(source.count).toBe(2)
  })

  it('disposes what the previous session held, exactly once', () => {
    const cache = cacheOf(1)
    const source = importer()
    const a = imageFor(cache, 1, '0xaa', source.make)!
    const b = imageFor(cache, 1, '0xbb', source.make)!
    imageFor(cache, 2, '0xaa', source.make)
    expect(a.disposals).toBe(1)
    expect(b.disposals).toBe(1)
    expect(cacheSize(cache)).toBe(1)
  })

  it('keeps only the new session after the switch', () => {
    const cache = cacheOf(1)
    const source = importer()
    imageFor(cache, 1, '0xaa', source.make)
    imageFor(cache, 2, '0xaa', source.make)
    expect(cache.session).toBe(2)
    expect(cacheSize(cache)).toBe(1)
  })
})

describe('teardown disposes every image exactly once', () => {
  it('disposes all of them and reports the count', () => {
    const cache = cacheOf()
    const source = importer()
    const held = ['0xaa', '0xbb', '0xcc'].map((k) => imageFor(cache, 1, k, source.make)!)
    expect(disposeAll(cache)).toBe(3)
    for (const image of held) expect(image.disposals).toBe(1)
  })

  it('is idempotent, so an unmount racing a shutdown disposes nothing twice', () => {
    const cache = cacheOf()
    const source = importer()
    const image = imageFor(cache, 1, '0xaa', source.make)!
    expect(disposeAll(cache)).toBe(1)
    expect(disposeAll(cache)).toBe(0)
    expect(image.disposals).toBe(1)
  })

  it('refuses to import after closing, so a late tick leaks nothing', () => {
    const cache = cacheOf()
    const source = importer()
    disposeAll(cache)
    expect(imageFor(cache, 1, '0xaa', source.make)).toBeNull()
    expect(source.count).toBe(0)
    expect(cacheSize(cache)).toBe(0)
  })

  it('refuses a session change after closing too', () => {
    const cache = cacheOf(1)
    const source = importer()
    imageFor(cache, 1, '0xaa', source.make)
    disposeAll(cache)
    expect(imageFor(cache, 2, '0xaa', source.make)).toBeNull()
    expect(source.count).toBe(1)
  })

  it('leaves nothing held when there was nothing to hold', () => {
    expect(disposeAll(cacheOf())).toBe(0)
  })
})
