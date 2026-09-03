import { describe, expect, it } from 'vitest'
import {
  cachedMeasurement,
  createOverlayMeasurementCache,
  createOverlayRegistry,
  duplicateOverlayTypes,
  pruneOverlayMeasurements,
  rememberMeasurement,
  rendererForType,
  revisionOf,
  type OverlayMeasurement,
  type OverlayRenderer,
} from '../src/overlays'

/**
 * The overlay registry and measurement cache, as units.
 *
 * How they behave *inside a composition* lives in `composeFrame.test.ts`, where
 * a real resolved scene drives them. What is here is the machinery on its own:
 * exclusive type ownership, and a cache whose key is an id, a resource
 * identity, a project size and a renderer revision.
 */

const SIZE = { width: 1080, height: 1920 }
const READY: OverlayMeasurement = { status: 'ready', size: { width: 200, height: 100 } }

function synthetic(types: readonly string[] = ['synthetic']) {
  return {
    types,
    measure: () => READY,
    draw: () => {},
  } as OverlayRenderer
}

describe('type ownership is exclusive and registration fails otherwise', () => {
  it('refuses two renderers claiming one type', () => {
    expect(() => createOverlayRegistry([synthetic(), synthetic()])).toThrow(/more than one/)
  })

  it('names every duplicated type, not just the first', () => {
    const a = synthetic(['text', 'badge', 'sticker'])
    const b = synthetic(['badge', 'sticker'])
    expect(duplicateOverlayTypes([a, b])).toEqual(['badge', 'sticker'])
  })

  it('allows renderers with disjoint claims', () => {
    const registry = createOverlayRegistry([
      synthetic(['text']),
      synthetic(['badge']),
    ])
    expect(rendererForType(registry, 'text')).not.toBeNull()
    expect(rendererForType(registry, 'badge')).not.toBeNull()
    expect(rendererForType(registry, 'sticker')).toBeNull()
    expect(registry.duplicates).toEqual([])
  })

  it('resolves the same renderer whatever order the array is in', () => {
    // "First wins" would make the drawn result depend on an import list.
    const text = synthetic(['text'])
    const badge = synthetic(['badge'])
    expect(rendererForType(createOverlayRegistry([text, badge]), 'text')).toBe(
      rendererForType(createOverlayRegistry([badge, text]), 'text'),
    )
  })

})

describe('the measurement cache keys on id, resource, size and revision', () => {
  const renderer = () => synthetic()

  it('serves a repeat of the same resource', () => {
    const cache = createOverlayMeasurementCache()
    const r = renderer()
    const resource = {}
    expect(cachedMeasurement(cache, 'o1', resource, r, SIZE)).toBeNull()
    rememberMeasurement(cache, 'o1', resource, r, SIZE, READY)
    expect(cachedMeasurement(cache, 'o1', resource, r, SIZE)).toEqual(READY)
  })

  it('misses when the resource is replaced under the same id', () => {
    const cache = createOverlayMeasurementCache()
    const r = renderer()
    rememberMeasurement(cache, 'o1', {}, r, SIZE, READY)
    expect(cachedMeasurement(cache, 'o1', {}, r, SIZE)).toBeNull()
  })

  it('misses on a different project size', () => {
    const cache = createOverlayMeasurementCache()
    const r = renderer()
    const resource = {}
    rememberMeasurement(cache, 'o1', resource, r, SIZE, READY)
    expect(cachedMeasurement(cache, 'o1', resource, r, { width: 720, height: 1280 })).toBeNull()
  })

  it('misses on a different renderer', () => {
    const cache = createOverlayMeasurementCache()
    const resource = {}
    rememberMeasurement(cache, 'o1', resource, renderer(), SIZE, READY)
    expect(cachedMeasurement(cache, 'o1', resource, renderer(), SIZE)).toBeNull()
  })

  it('misses when the revision moves, plain or shared', () => {
    for (const bump of [
      () => {
        const r = renderer() as OverlayRenderer & { revision: number }
        r.revision = 0
        return { r, move: () => { r.revision = 1 } }
      },
      () => {
        const shared = { value: 0 }
        const r = renderer() as OverlayRenderer & { revision: { value: number } }
        r.revision = shared
        return { r, move: () => { shared.value = 1 } }
      },
    ]) {
      const cache = createOverlayMeasurementCache()
      const { r, move } = bump()
      const resource = {}
      rememberMeasurement(cache, 'o1', resource, r, SIZE, READY)
      expect(cachedMeasurement(cache, 'o1', resource, r, SIZE)).toEqual(READY)
      move()
      expect(cachedMeasurement(cache, 'o1', resource, r, SIZE)).toBeNull()
    }
  })

  it('never caches pending, so a font that arrives is asked again', () => {
    const cache = createOverlayMeasurementCache()
    const r = renderer()
    const resource = {}
    rememberMeasurement(cache, 'o1', resource, r, SIZE, { status: 'pending' })
    expect(cache.entries.size).toBe(0)
  })

  it('replaces rather than accumulating under one id', () => {
    const cache = createOverlayMeasurementCache()
    const r = renderer()
    for (let i = 0; i < 20; i += 1) rememberMeasurement(cache, 'o1', { i }, r, SIZE, READY)
    expect(cache.entries.size).toBe(1)
  })
})

describe('pruning is by id and happens once per marker', () => {
  it('drops ids the caller no longer lists', () => {
    const cache = createOverlayMeasurementCache()
    const r = synthetic()
    rememberMeasurement(cache, 'a', {}, r, SIZE, READY)
    rememberMeasurement(cache, 'b', {}, r, SIZE, READY)
    pruneOverlayMeasurements(cache, 'scene-1', ['a'])
    expect([...cache.entries.keys()]).toEqual(['a'])
  })

  it('does nothing when the marker has not moved', () => {
    const cache = createOverlayMeasurementCache()
    const r = synthetic()
    rememberMeasurement(cache, 'a', {}, r, SIZE, READY)
    pruneOverlayMeasurements(cache, 'scene-1', ['a'])
    rememberMeasurement(cache, 'b', {}, r, SIZE, READY)
    // Same marker: the walk is skipped, so `b` survives even though it is not
    // in the list. Cheap on every frame between edits, which is the point.
    pruneOverlayMeasurements(cache, 'scene-1', ['a'])
    expect(cache.entries.size).toBe(2)
  })

  it('prunes again when the marker moves', () => {
    const cache = createOverlayMeasurementCache()
    const r = synthetic()
    rememberMeasurement(cache, 'a', {}, r, SIZE, READY)
    rememberMeasurement(cache, 'b', {}, r, SIZE, READY)
    pruneOverlayMeasurements(cache, 'scene-1', ['a'])
    pruneOverlayMeasurements(cache, 'scene-2', [])
    expect(cache.entries.size).toBe(0)
  })
})

describe('the revision is read the same way wherever it comes from', () => {
  it('treats absence as zero', () => {
    expect(revisionOf({ types: [] } as never)).toBe(0)
  })

  it('reads a plain number', () => {
    expect(revisionOf({ types: [], revision: 7 } as never)).toBe(7)
  })

  it('reads a shared value', () => {
    expect(revisionOf({ types: [], revision: { value: 9 } } as never)).toBe(9)
  })
})
