import { describe, expect, it } from 'vitest'
import { MICROS_PER_SECOND } from '../src/time'
import {
  thumbnailKey,
  thumbnailTimes,
  prioritise,
  createThumbnailPolicy,
  type ThumbnailRequest,
} from '../src/thumbnails'

const S = MICROS_PER_SECOND

describe('thumbnailKey', () => {
  it('identifies a request by source, time and size', () => {
    const base: ThumbnailRequest = { source: 'a.mp4', sourceTimeUs: 1 * S, widthPx: 64 }
    expect(thumbnailKey(base)).toBe(thumbnailKey({ ...base }))
    expect(thumbnailKey(base)).not.toBe(thumbnailKey({ ...base, sourceTimeUs: 2 * S }))
    expect(thumbnailKey(base)).not.toBe(thumbnailKey({ ...base, widthPx: 128 }))
    expect(thumbnailKey(base)).not.toBe(thumbnailKey({ ...base, source: 'b.mp4' }))
  })

  it('does not confuse two sources whose descriptors differ only in nesting', () => {
    const a = thumbnailKey({ source: { uri: 'x' }, sourceTimeUs: 0, widthPx: 64 })
    const b = thumbnailKey({ source: 'x', sourceTimeUs: 0, widthPx: 64 })
    expect(a).not.toBe(b)
  })
})

describe('thumbnailTimes', () => {
  it('covers a clip window at the requested spacing', () => {
    const times = thumbnailTimes({ startUs: 0, endUs: 4 * S, everyUs: 1 * S })
    expect(times).toEqual([0, 1 * S, 2 * S, 3 * S])
  })

  it('starts at the trim, not at the source origin', () => {
    const times = thumbnailTimes({ startUs: 10 * S, endUs: 12 * S, everyUs: 1 * S })
    expect(times).toEqual([10 * S, 11 * S])
  })

  it('always yields at least one frame, however short the window', () => {
    expect(thumbnailTimes({ startUs: 0, endUs: 1000, everyUs: 1 * S })).toEqual([0])
  })

  it('is empty for an empty window', () => {
    expect(thumbnailTimes({ startUs: 5 * S, endUs: 5 * S, everyUs: 1 * S })).toEqual([])
  })

  it('refuses a non-positive spacing rather than looping forever', () => {
    expect(() => thumbnailTimes({ startUs: 0, endUs: 1 * S, everyUs: 0 })).toThrow()
  })
})

describe('prioritise', () => {
  const times = [0, 1 * S, 2 * S, 3 * S, 4 * S, 5 * S]

  it('puts what is on screen first, in order', () => {
    const ordered = prioritise(times, { fromUs: 2 * S, toUs: 4 * S })
    expect(ordered.slice(0, 3)).toEqual([2 * S, 3 * S, 4 * S])
  })

  it('then the nearest off-screen frames, closest first', () => {
    const ordered = prioritise(times, { fromUs: 2 * S, toUs: 3 * S })
    // 1s and 4s are one second outside; 0s and 5s are two.
    expect(ordered).toEqual([2 * S, 3 * S, 1 * S, 4 * S, 0, 5 * S])
  })

  it('keeps everything, so nothing is silently dropped', () => {
    expect(prioritise(times, { fromUs: 0, toUs: 0 })).toHaveLength(times.length)
  })
})

describe('createThumbnailPolicy', () => {
  it('reports a hit without asking the provider again', () => {
    const policy = createThumbnailPolicy({ capacity: 4 })
    const request: ThumbnailRequest = { source: 'a', sourceTimeUs: 0, widthPx: 64 }
    expect(policy.lookup(request)).toBe('miss')
    policy.store(request, 'image-1')
    expect(policy.lookup(request)).toBe('hit')
    expect(policy.get(request)).toBe('image-1')
  })

  it('reports a request already in flight, so it is not issued twice', () => {
    const policy = createThumbnailPolicy({ capacity: 4 })
    const request: ThumbnailRequest = { source: 'a', sourceTimeUs: 0, widthPx: 64 }
    policy.begin(request)
    expect(policy.lookup(request)).toBe('pending')
    policy.store(request, 'image-1')
    expect(policy.lookup(request)).toBe('hit')
  })

  it('evicts least-recently-used first, and says what it evicted', () => {
    const policy = createThumbnailPolicy({ capacity: 2 })
    const a: ThumbnailRequest = { source: 'a', sourceTimeUs: 0, widthPx: 64 }
    const b: ThumbnailRequest = { source: 'b', sourceTimeUs: 0, widthPx: 64 }
    const c: ThumbnailRequest = { source: 'c', sourceTimeUs: 0, widthPx: 64 }
    policy.store(a, 'A')
    policy.store(b, 'B')
    policy.get(a) // 'a' is now the most recently used
    const evicted = policy.store(c, 'C')
    expect(evicted).toEqual(['B'])
    expect(policy.lookup(b)).toBe('miss')
    expect(policy.lookup(a)).toBe('hit')
  })

  it('never exceeds its capacity', () => {
    const policy = createThumbnailPolicy({ capacity: 3 })
    for (let i = 0; i < 50; i++) {
      policy.store({ source: 'a', sourceTimeUs: i * S, widthPx: 64 }, `img-${i}`)
    }
    expect(policy.size()).toBe(3)
  })

  it('drops a cancelled request without storing it', () => {
    const policy = createThumbnailPolicy({ capacity: 4 })
    const request: ThumbnailRequest = { source: 'a', sourceTimeUs: 0, widthPx: 64 }
    policy.begin(request)
    policy.cancel(request)
    expect(policy.lookup(request)).toBe('miss')
    expect(policy.pending()).toBe(0)
  })

  it('clears everything for one source when it is replaced', () => {
    const policy = createThumbnailPolicy({ capacity: 8 })
    policy.store({ source: 'a', sourceTimeUs: 0, widthPx: 64 }, 'A0')
    policy.store({ source: 'a', sourceTimeUs: 1 * S, widthPx: 64 }, 'A1')
    policy.store({ source: 'b', sourceTimeUs: 0, widthPx: 64 }, 'B0')
    const dropped = policy.evictSource('a')
    expect(dropped.sort()).toEqual(['A0', 'A1'])
    expect(policy.size()).toBe(1)
  })
})
