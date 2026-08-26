import { describe, expect, it, vi } from 'vitest'
import { AssetLoadError, describeUri, forwardAssetErrors } from '../src/assetError'
import { createAssetStore, type AssetStore } from '../src/assetStore'
import { findUnresolvedLayers } from '../src/preload'

/** Flush pending microtasks so a started load settles. */
const settle = () => new Promise((r) => setTimeout(r, 0))

interface Harness {
  store: AssetStore<string>
  loads: string[]
  changes: () => number
  errors: unknown[]
  fail: (uri: string, message?: string) => void
  succeed: (uri: string) => void
}

function harness(options: { listen?: boolean } = {}): Harness {
  const listen = options.listen ?? true
  const failing = new Set<string>()
  const loads: string[] = []
  const errors: unknown[] = []
  let changes = 0
  const store = createAssetStore<string>({
    keyFor: (source) => `uri:${String(source)}`,
    load: async (source, key) => {
      loads.push(key)
      if (failing.has(String(source))) throw new Error('decode failed')
      return `image(${String(source)})`
    },
    wrapError: (error, source, key) =>
      new AssetLoadError(key, typeof source === 'string' ? source : null, error),
  })
  if (listen) {
    store.subscribe(() => {
      changes++
    })
    store.subscribeErrors((e) => errors.push(e))
  }
  return {
    store,
    loads,
    errors,
    changes: () => changes,
    fail: (uri) => failing.add(uri),
    succeed: (uri) => failing.delete(uri),
  }
}

describe('successful loads', () => {
  it('resolve is null first, then the decoded value', async () => {
    const h = harness()
    expect(h.store.resolve('a.png')).toBeNull()
    await settle()
    expect(h.store.resolve('a.png')).toBe('image(a.png)')
  })

  it('notifies normal subscribers when a pending asset lands', async () => {
    const h = harness()
    h.store.resolve('a.png')
    expect(h.changes()).toBe(0)
    await settle()
    expect(h.changes()).toBe(1)
    expect(h.errors).toEqual([])
  })

  it('deduplicates concurrent work for one source', async () => {
    const h = harness()
    h.store.resolve('a.png')
    h.store.resolve('a.png')
    void h.store.ensure('a.png')
    await settle()
    expect(h.loads).toEqual(['uri:a.png'])
  })

  it('serves a cached value without loading again', async () => {
    const h = harness()
    await h.store.ensure('a.png')
    h.store.resolve('a.png')
    await h.store.ensure('a.png')
    expect(h.loads).toEqual(['uri:a.png'])
  })

  it('passthrough sources bypass the cache entirely', async () => {
    const loads: string[] = []
    const store = createAssetStore<string>({
      keyFor: () => 'k',
      load: async (s) => {
        loads.push(String(s))
        return 'loaded'
      },
      passthrough: (s) => (typeof s === 'string' && s.startsWith('ready:') ? s : null),
    })
    expect(store.resolve('ready:x')).toBe('ready:x')
    await expect(store.ensure('ready:x')).resolves.toBe('ready:x')
    expect(loads).toEqual([])
  })
})

describe('failed loads', () => {
  it('reports an async failure exactly once', async () => {
    const h = harness()
    h.fail('bad.png')
    h.store.resolve('bad.png')
    await settle()
    expect(h.errors).toHaveLength(1)
    expect(h.errors[0]).toBeInstanceOf(AssetLoadError)
  })

  it('does not re-report or retry on later renders', async () => {
    const h = harness()
    h.fail('bad.png')
    h.store.resolve('bad.png')
    await settle()
    // simulate many subsequent renders hitting the same broken source
    for (let i = 0; i < 25; i++) h.store.resolve('bad.png')
    await settle()
    expect(h.errors).toHaveLength(1)
    expect(h.loads).toEqual(['uri:bad.png'])
  })

  it('a failed asset keeps resolving to null', async () => {
    const h = harness()
    h.fail('bad.png')
    h.store.resolve('bad.png')
    await settle()
    expect(h.store.resolve('bad.png')).toBeNull()
  })

  it('does not notify success subscribers', async () => {
    const h = harness()
    h.fail('bad.png')
    h.store.resolve('bad.png')
    await settle()
    expect(h.changes()).toBe(0)
  })

  it('ensure rejects, and keeps rejecting without re-attempting the decode', async () => {
    const h = harness()
    h.fail('bad.png')
    await expect(h.store.ensure('bad.png')).rejects.toBeInstanceOf(AssetLoadError)
    await expect(h.store.ensure('bad.png')).rejects.toBeInstanceOf(AssetLoadError)
    expect(h.loads).toEqual(['uri:bad.png'])
    expect(h.errors).toHaveLength(1)
  })

  it('one failure does not poison other sources', async () => {
    const h = harness()
    h.fail('bad.png')
    h.store.resolve('bad.png')
    h.store.resolve('good.png')
    await settle()
    expect(h.store.resolve('good.png')).toBe('image(good.png)')
    expect(h.errors).toHaveLength(1)
  })

  it('a fire-and-forget resolve does not leave an unhandled rejection', async () => {
    const h = harness()
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    h.fail('bad.png')
    h.store.resolve('bad.png')
    await settle()
    await settle()
    process.off('unhandledRejection', unhandled)
    expect(unhandled).not.toHaveBeenCalled()
  })

  it('a throwing error subscriber cannot break the store', async () => {
    const store = createAssetStore<string>({
      keyFor: (s) => String(s),
      load: async () => {
        throw new Error('nope')
      },
    })
    store.subscribeErrors(() => {
      throw new Error('subscriber exploded')
    })
    const seen: unknown[] = []
    store.subscribeErrors((e) => seen.push(e))
    store.resolve('bad')
    await settle()
    expect(seen).toHaveLength(1)
  })
})

describe('announcement is once per cache lifetime', () => {
  it('a failure with nobody listening reaches the first subscriber', async () => {
    const h = harness({ listen: false })
    h.fail('bad.png')
    h.store.resolve('bad.png')
    await settle()

    const seen: unknown[] = []
    h.store.subscribeErrors((e) => seen.push(e))
    expect(seen).toHaveLength(1)
    expect(seen[0]).toBeInstanceOf(AssetLoadError)
  })

  it('is not replayed to a canvas that unmounts and remounts', async () => {
    const h = harness({ listen: false })
    h.fail('bad.png')
    h.store.resolve('bad.png')
    await settle()

    // first mount hears about it
    const first: unknown[] = []
    const off = h.store.subscribeErrors((e) => first.push(e))
    expect(first).toHaveLength(1)

    // unmount, then remount: the same failure must not be reported again
    off()
    const second: unknown[] = []
    h.store.subscribeErrors((e) => second.push(e))
    expect(second).toEqual([])
  })

  it('is not replayed when an effect re-runs and re-subscribes twice', async () => {
    const h = harness({ listen: false })
    h.fail('bad.png')
    h.store.resolve('bad.png')
    await settle()

    // React Strict Mode: subscribe, cleanup, subscribe again
    const seen: unknown[] = []
    const listener = (e: unknown) => seen.push(e)
    h.store.subscribeErrors(listener)()
    h.store.subscribeErrors(listener)
    expect(seen).toHaveLength(1)
  })

  it('a failure announced live is not replayed to a later subscriber', async () => {
    const h = harness()
    h.fail('bad.png')
    h.store.resolve('bad.png')
    await settle()
    expect(h.errors).toHaveLength(1)

    const late: unknown[] = []
    h.store.subscribeErrors((e) => late.push(e))
    expect(late).toEqual([])
  })

  it('reaches every subscriber attached when it happens', async () => {
    const h = harness({ listen: false })
    const a: unknown[] = []
    const b: unknown[] = []
    h.store.subscribeErrors((e) => a.push(e))
    h.store.subscribeErrors((e) => b.push(e))
    h.fail('bad.png')
    h.store.resolve('bad.png')
    await settle()
    expect(a).toHaveLength(1)
    expect(b).toHaveLength(1)
  })

  it('a new subscriber gets nothing when no asset has failed', async () => {
    const h = harness({ listen: false })
    h.store.resolve('a.png')
    await settle()
    const late: unknown[] = []
    h.store.subscribeErrors((e) => late.push(e))
    expect(late).toEqual([])
  })

  it('invalidating lets the next subscriber hear about it again', async () => {
    const h = harness({ listen: false })
    h.fail('flaky.png')
    h.store.resolve('flaky.png')
    await settle()
    h.store.subscribeErrors(() => {})()

    h.store.invalidate('flaky.png')
    h.store.resolve('flaky.png')
    await settle()

    const seen: unknown[] = []
    h.store.subscribeErrors((e) => seen.push(e))
    expect(seen).toHaveLength(1)
  })
})

describe('invalidate', () => {
  it('lets a previously failed source be retried and report again', async () => {
    const h = harness()
    h.fail('flaky.png')
    h.store.resolve('flaky.png')
    await settle()
    expect(h.errors).toHaveLength(1)

    h.store.invalidate('flaky.png')
    h.store.resolve('flaky.png')
    await settle()
    // the retry failed too, and that is a new report
    expect(h.errors).toHaveLength(2)
    expect(h.loads).toHaveLength(2)
  })

  it('a retry that succeeds resolves normally', async () => {
    const h = harness()
    h.fail('flaky.png')
    h.store.resolve('flaky.png')
    await settle()

    h.succeed('flaky.png')
    h.store.invalidate('flaky.png')
    h.store.resolve('flaky.png')
    await settle()
    expect(h.store.resolve('flaky.png')).toBe('image(flaky.png)')
    expect(h.errors).toHaveLength(1)
  })

  it('drops a cached value so it loads again', async () => {
    const h = harness()
    await h.store.ensure('a.png')
    h.store.invalidate('a.png')
    await h.store.ensure('a.png')
    expect(h.loads).toEqual(['uri:a.png', 'uri:a.png'])
  })
})

describe('invalidate while a load is in flight', () => {
  /** A store whose loads settle only when the test says so. */
  function deferred() {
    const settlers = new Map<string, { ok: (v: string) => void; fail: (e: unknown) => void }>()
    const loads: string[] = []
    const errors: unknown[] = []
    let changes = 0
    const store = createAssetStore<string>({
      keyFor: (s) => `uri:${String(s)}`,
      load: (source, key) => {
        loads.push(key)
        return new Promise<string>((resolve, reject) => {
          settlers.set(`${key}#${loads.length}`, { ok: resolve, fail: reject })
        })
      },
      wrapError: (error, source, key) =>
        new AssetLoadError(key, typeof source === 'string' ? source : null, error),
    })
    store.subscribe(() => {
      changes++
    })
    store.subscribeErrors((e) => errors.push(e))
    const nth = (key: string, n: number) => settlers.get(`uri:${key}#${n}`)!
    return { store, loads, errors, nth, changes: () => changes }
  }

  it('a superseded success does not repopulate the cache', async () => {
    const d = deferred()
    d.store.resolve('slow.png')
    d.store.invalidate('slow.png')

    // the original request finally arrives, after the invalidation
    d.nth('slow.png', 1).ok('stale-image')
    await settle()

    expect(d.store.resolve('slow.png')).toBeNull()
    expect(d.changes()).toBe(0)
  })

  it('a superseded failure is neither latched nor reported', async () => {
    const d = deferred()
    d.store.resolve('slow.png')
    d.store.invalidate('slow.png')

    d.nth('slow.png', 1).fail(new Error('too late'))
    await settle()

    expect(d.errors).toEqual([])
    // not latched: the next use starts fresh work rather than short-circuiting
    d.store.resolve('slow.png')
    expect(d.loads).toHaveLength(2)
  })

  it('a retry starts new work instead of joining the stale request', async () => {
    const d = deferred()
    d.store.resolve('slow.png')
    d.store.invalidate('slow.png')
    d.store.resolve('slow.png')
    expect(d.loads).toEqual(['uri:slow.png', 'uri:slow.png'])

    // the stale one lands first and is ignored; the retry decides the outcome
    d.nth('slow.png', 1).ok('stale-image')
    await settle()
    expect(d.store.resolve('slow.png')).toBeNull()

    d.nth('slow.png', 2).ok('fresh-image')
    await settle()
    expect(d.store.resolve('slow.png')).toBe('fresh-image')
  })

  it('a retry can succeed after the superseded request failed', async () => {
    const d = deferred()
    d.store.resolve('slow.png')
    d.store.invalidate('slow.png')
    d.store.resolve('slow.png')

    d.nth('slow.png', 1).fail(new Error('too late'))
    await settle()
    d.nth('slow.png', 2).ok('fresh-image')
    await settle()

    expect(d.store.resolve('slow.png')).toBe('fresh-image')
    expect(d.errors).toEqual([])
  })

  it('ensure() callers of a superseded request still see their rejection', async () => {
    const d = deferred()
    const inFlight = d.store.ensure('slow.png')
    d.store.invalidate('slow.png')
    d.nth('slow.png', 1).fail(new Error('too late'))
    await expect(inFlight).rejects.toBeInstanceOf(AssetLoadError)
    // …but the store did not record it
    expect(d.errors).toEqual([])
  })

  it('a load that settles normally still clears its pending slot', async () => {
    const d = deferred()
    d.store.resolve('a.png')
    d.nth('a.png', 1).ok('image')
    await settle()
    expect(d.store.resolve('a.png')).toBe('image')
    expect(d.loads).toHaveLength(1)
  })
})

describe('unsubscribe', () => {
  it('stops delivering errors after cleanup', async () => {
    const h = harness()
    const seen: unknown[] = []
    const off = h.store.subscribeErrors((e) => seen.push(e))
    off()
    h.fail('bad.png')
    h.store.resolve('bad.png')
    await settle()
    expect(seen).toEqual([])
    // the harness subscriber, still attached, did see it
    expect(h.errors).toHaveLength(1)
  })

  it('stops delivering change notifications after cleanup', async () => {
    const h = harness()
    let seen = 0
    const off = h.store.subscribe(() => {
      seen++
    })
    off()
    h.store.resolve('a.png')
    await settle()
    expect(seen).toBe(0)
  })
})

// ─────────────────────────────────────────────────────────────
// onError forwarding — the adapter EditorCanvas mounts
// ─────────────────────────────────────────────────────────────

describe('forwardAssetErrors', () => {
  function fakeAssets() {
    const listeners = new Set<(e: unknown) => void>()
    return {
      subscribeErrors(listener: (e: unknown) => void) {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      emit(error: unknown) {
        for (const l of [...listeners]) l(error)
      },
      count: () => listeners.size,
    }
  }

  it('forwards a failure to the current handler', () => {
    const assets = fakeAssets()
    const handler = vi.fn()
    forwardAssetErrors(assets, () => handler)
    const error = new Error('boom')
    assets.emit(error)
    expect(handler).toHaveBeenCalledWith(error)
  })

  it('swapping the handler does not need a new subscription', () => {
    const assets = fakeAssets()
    let handler = vi.fn()
    forwardAssetErrors(assets, () => handler)
    expect(assets.count()).toBe(1)

    const replacement = vi.fn()
    handler = replacement
    assets.emit(new Error('boom'))

    expect(assets.count()).toBe(1)
    expect(replacement).toHaveBeenCalledTimes(1)
  })

  it('tolerates no handler at all', () => {
    const assets = fakeAssets()
    forwardAssetErrors(assets, () => undefined)
    expect(() => assets.emit(new Error('boom'))).not.toThrow()
  })

  it('unsubscribes on cleanup', () => {
    const assets = fakeAssets()
    const handler = vi.fn()
    const off = forwardAssetErrors(assets, () => handler)
    off()
    expect(assets.count()).toBe(0)
    assets.emit(new Error('boom'))
    expect(handler).not.toHaveBeenCalled()
  })
})

describe('error context', () => {
  it('names the failing URI', () => {
    const error = new AssetLoadError('uri:file:///tmp/cat.heic', 'file:///tmp/cat.heic', new Error('decode failed'))
    expect(error.message).toContain('file:///tmp/cat.heic')
    expect(error.message).toContain('decode failed')
    expect(error.uri).toBe('file:///tmp/cat.heic')
    expect(error.assetKey).toBe('uri:file:///tmp/cat.heic')
  })

  it('keeps the underlying failure as the cause', () => {
    const cause = new Error('root')
    expect(new AssetLoadError('k', null, cause).cause).toBe(cause)
  })

  it('falls back to the asset key when there is no URI', () => {
    expect(new AssetLoadError('obj:3', null, new Error('x')).message).toContain('obj:3')
  })

  it('summarises a data URI instead of inlining the payload', () => {
    const uri = `data:image/png;base64,${'A'.repeat(50_000)}`
    const described = describeUri(uri)
    expect(described).toContain('image/png')
    expect(described.length).toBeLessThan(80)
    expect(new AssetLoadError('k', uri, new Error('x')).message.length).toBeLessThan(160)
  })

  it('truncates a very long ordinary URI', () => {
    const described = describeUri(`https://example.com/${'p'.repeat(500)}.jpg`)
    expect(described.length).toBeLessThan(120)
    expect(described.endsWith('…')).toBe(true)
  })

  it('leaves a short URI intact', () => {
    expect(describeUri('https://example.com/a.jpg')).toBe('https://example.com/a.jpg')
  })
})

// ─────────────────────────────────────────────────────────────
// Export preloading — the unresolved-asset contract
// ─────────────────────────────────────────────────────────────

describe('export preloading', () => {
  const ok = async () => 'image'
  const failFor = (bad: Set<string>) => async (s: unknown) => {
    if (bad.has(String(s))) throw new Error('cannot load')
    return 'image'
  }

  it('resolves to no failures when every source loads', async () => {
    expect(
      await findUnresolvedLayers(
        [
          { id: 'a', sources: ['x.png'] },
          { id: 'b', sources: ['y.png', 'lut.png'] },
        ],
        ok,
      ),
    ).toEqual([])
  })

  it('reports the layer id of an unresolvable source', async () => {
    expect(
      await findUnresolvedLayers(
        [
          { id: 'a', sources: ['x.png'] },
          { id: 'b', sources: ['missing.png'] },
        ],
        failFor(new Set(['missing.png'])),
      ),
    ).toEqual(['b'])
  })

  it('reports a layer once even when several of its sources fail', async () => {
    expect(
      await findUnresolvedLayers(
        [{ id: 'b', sources: ['missing.png', 'lut-missing.png'] }],
        failFor(new Set(['missing.png', 'lut-missing.png'])),
      ),
    ).toEqual(['b'])
  })

  it('collects every failing layer', async () => {
    const failures = await findUnresolvedLayers(
      [
        { id: 'a', sources: ['bad1'] },
        { id: 'b', sources: ['good'] },
        { id: 'c', sources: ['bad2'] },
      ],
      failFor(new Set(['bad1', 'bad2'])),
    )
    expect(failures.sort()).toEqual(['a', 'c'])
  })

  it('layers without sources never fail', async () => {
    expect(await findUnresolvedLayers([{ id: 'text', sources: [] }], failFor(new Set()))).toEqual([])
  })

  it('a failed asset cache still rejects export preloading', async () => {
    // the real wiring: a latched failure keeps rejecting ensure()
    const h = harness()
    h.fail('bad.png')
    h.store.resolve('bad.png')
    await settle()
    expect(
      await findUnresolvedLayers([{ id: 'img', sources: ['bad.png'] }], (s) => h.store.ensure(s)),
    ).toEqual(['img'])
  })
})
