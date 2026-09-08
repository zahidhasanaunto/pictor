import { describe, expect, it, vi } from 'vitest'
import {
  SYSTEM_FACE,
  createFontStore,
  fontIdentityMismatch,
  type FontFaceRecord,
  type FontResource,
  type FontStore,
} from '../src/fontStore'

/**
 * The font store's lifecycle, which the sheet's every message depends on.
 *
 * `ready` has to mean "the provider used by measurement and rasterisation can
 * prepare this exact face now". The previous implementation recorded which
 * families had been *attempted* and swallowed rejections, which cannot tell
 * loading from failed — so these tests are mostly about the difference between
 * those two, and about not moving the revision when nothing observable did.
 */

const flush = () => new Promise((r) => setTimeout(r, 0))

interface Harness {
  store: FontStore
  registered: string[]
  changes: () => number
  resolveLoad(id: string, resourceId?: string): void
  rejectLoad(id: string, reason?: string): void
  pendingCount(id: string): number
}

function harness(options: { registerThrows?: string } = {}): Harness {
  /*
    One record per attempt, settled once.

    Keeping separate resolve and reject queues let a later `resolveLoad` replay
    an attempt that had already failed — the harness answering for a load the
    store had long since superseded, which looks exactly like the store
    accepting stale results.
  */
  interface Attempt { resolve(r: FontResource): void; reject(e: unknown): void; done: boolean }
  const attempts = new Map<string, Attempt[]>()
  const registered: string[] = []
  let changes = 0

  const take = (id: string): Attempt | undefined =>
    (attempts.get(id) ?? []).find((a) => !a.done)

  const store = createFontStore({
    load: (face) =>
      new Promise<FontResource>((resolve, reject) => {
        if (!attempts.has(face.id)) attempts.set(face.id, [])
        attempts.get(face.id)!.push({ resolve, reject, done: false })
      }),
    register: (face, resource) => {
      if (options.registerThrows === face.id) throw new Error('provider refused')
      registered.push(`${face.id}@${resource.resourceId}`)
    },
  })
  store.subscribe(() => {
    changes += 1
  })
  return {
    store,
    registered,
    changes: () => changes,
    resolveLoad(id, resourceId = `${id}-v1`) {
      const attempt = take(id)
      if (!attempt) return
      attempt.done = true
      attempt.resolve({ handle: {}, resourceId })
    },
    rejectLoad(id, reason = 'network') {
      const attempt = take(id)
      if (!attempt) return
      attempt.done = true
      attempt.reject(new Error(reason))
    },
    pendingCount: (id) => (attempts.get(id) ?? []).filter((a) => !a.done).length,
  }
}

const registry = (...fonts: Array<{ family: string; label?: string; id?: string }>) =>
  ({ fonts: fonts.map((f) => ({ ...f, source: {} })) }) as never

describe('the system face', () => {
  it('is ready synchronously, with no asynchronous attempt at all', () => {
    const { store, registered } = harness()
    expect(store.status(SYSTEM_FACE.id)).toBe('ready')
    // Registered through the real provider path, before anything is loaded.
    expect(registered).toEqual([`${SYSTEM_FACE.id}@provider-default`])
    expect(store.resourceOf(SYSTEM_FACE.id)).toBe('provider-default')
  })

  it('is in the face list like any other', () => {
    const { store } = harness()
    expect(store.faces().map((f) => f.id)).toContain(SYSTEM_FACE.id)
  })
})

describe('a face’s lifecycle', () => {
  it('goes pending then ready, and is only ready once installed', async () => {
    const h = harness()
    h.store.ensure(registry({ family: 'Serif', id: 'serif' }))
    expect(h.store.status('serif')).toBe('pending')
    expect(h.registered).not.toContain('serif@serif-v1')

    h.resolveLoad('serif')
    await flush()
    expect(h.store.status('serif')).toBe('ready')
    expect(h.registered).toContain('serif@serif-v1')
  })

  it('goes pending then missing, keeping a cause that is not for a person', async () => {
    const h = harness()
    h.store.ensure(registry({ family: 'Serif', id: 'serif', label: 'Serif Display' }))
    h.rejectLoad('serif', 'ENOENT')
    await flush()
    expect(h.store.status('serif')).toBe('missing')
    expect(h.store.causeOf('serif')).toContain('ENOENT')
    // The label is what a person sees; the cause is for a log.
    expect(h.store.faces().find((f) => f.id === 'serif')!.label).toBe('Serif Display')
  })

  it('is missing when the provider refuses to install it', async () => {
    const h = harness({ registerThrows: 'serif' })
    h.store.ensure(registry({ family: 'Serif', id: 'serif' }))
    h.resolveLoad('serif')
    await flush()
    // Loaded is not the same as drawable. Only registration makes it ready.
    expect(h.store.status('serif')).toBe('missing')
    expect(h.store.causeOf('serif')).toContain('register failed')
  })

  it('never swallows a rejection', async () => {
    const h = harness()
    h.store.ensure(registry({ family: 'A', id: 'a' }))
    h.rejectLoad('a', 'boom')
    await flush()
    expect(h.store.causeOf('a')).toContain('boom')
  })
})

describe('concurrency', () => {
  it('deduplicates concurrent requests for the same face', async () => {
    const h = harness()
    h.store.ensure(registry({ family: 'A', id: 'a' }))
    h.store.ensure(registry({ family: 'A', id: 'a' }))
    h.store.ensure(registry({ family: 'A', id: 'a' }))
    // One load in flight, not three.
    expect(h.pendingCount('a')).toBe(1)
  })

  it('retries a missing face and can succeed the second time', async () => {
    const h = harness()
    h.store.ensure(registry({ family: 'A', id: 'a' }))
    h.rejectLoad('a')
    await flush()
    expect(h.store.status('a')).toBe('missing')

    expect(h.store.retry('a')).toBe(true)
    expect(h.store.status('a')).toBe('pending')
    h.resolveLoad('a', 'a-v2')
    await flush()
    expect(h.store.status('a')).toBe('ready')
    expect(h.store.resourceOf('a')).toBe('a-v2')
  })

  it('only retries a face that is missing', async () => {
    const h = harness()
    h.store.ensure(registry({ family: 'A', id: 'a' }))
    // Pending: a retry would start a second load.
    expect(h.store.retry('a')).toBe(false)
    h.resolveLoad('a')
    await flush()
    // Ready: a retry would drop a working face for no reason.
    expect(h.store.retry('a')).toBe(false)
  })

  it('ignores a stale success that lands after a retry', async () => {
    const h = harness()
    h.store.ensure(registry({ family: 'A', id: 'a' }))
    h.rejectLoad('a')
    await flush()
    h.store.retry('a')
    h.resolveLoad('a', 'a-v2')          // the retry
    await flush()
    h.resolveLoad('a', 'a-v1-late')      // the original, arriving late
    await flush()
    // The superseded attempt does not overwrite the one that replaced it.
    expect(h.store.status('a')).toBe('ready')
    expect(h.store.resourceOf('a')).toBe('a-v2')
  })

  it('ignores a stale failure that lands after a retry succeeded', async () => {
    const h = harness()
    h.store.ensure(registry({ family: 'A', id: 'a' }))
    h.rejectLoad('a')
    await flush()
    h.store.retry('a')
    h.resolveLoad('a', 'a-v2')
    await flush()
    h.rejectLoad('a', 'late failure')
    await flush()
    expect(h.store.status('a')).toBe('ready')
  })
})

describe('revisions and notifications', () => {
  it('does not move for reads', async () => {
    const h = harness()
    h.store.ensure(registry({ family: 'A', id: 'a' }))
    h.resolveLoad('a')
    await flush()
    const before = h.store.revision
    for (let i = 0; i < 5; i += 1) {
      h.store.status('a')
      h.store.faces()
      h.store.resolve({ fontId: 'a' })
    }
    expect(h.store.revision).toBe(before)
  })

  it('does not move for a redundant declaration', () => {
    const h = harness()
    h.store.ensure(registry({ family: 'A', id: 'a' }))
    const after = h.store.revision
    h.store.ensure(registry({ family: 'A', id: 'a' }))
    h.store.ensure(registry({ family: 'A', id: 'a' }))
    expect(h.store.revision).toBe(after)
  })

  it('moves once for each observable transition', async () => {
    const h = harness()
    const start = h.store.revision
    h.store.ensure(registry({ family: 'A', id: 'a' }))   // -> pending
    h.resolveLoad('a')
    await flush()                                          // -> ready
    expect(h.store.revision).toBe(start + 2)
    expect(h.changes()).toBe(2)
  })

  it('moves when the same id is backed by a different resource', async () => {
    /*
      Same face, new bytes. Nothing about the status changed, so a
      status-only comparison would miss it — and every paragraph measured
      against the old file would stay cached.
    */
    const h = harness()
    h.store.ensure(registry({ family: 'A', id: 'a' }))
    h.resolveLoad('a', 'a-v1')
    await flush()
    const before = h.store.revision

    h.store.ensure(registry({ family: 'A2', id: 'a' }))    // redeclared, new family
    h.resolveLoad('a', 'a-v2')
    await flush()
    expect(h.store.revision).toBeGreaterThan(before)
    expect(h.store.resourceOf('a')).toBe('a-v2')
  })

  it('stops notifying once disposed', async () => {
    const h = harness()
    h.store.ensure(registry({ family: 'A', id: 'a' }))
    const seen = h.changes()
    h.store.dispose()
    h.resolveLoad('a')
    await flush()
    expect(h.changes()).toBe(seen)
  })

  it('unsubscribes an individual listener', () => {
    const h = harness()
    const listener = vi.fn()
    const off = h.store.subscribe(listener)
    h.store.ensure(registry({ family: 'A', id: 'a' }))
    expect(listener).toHaveBeenCalledTimes(1)
    off()
    h.store.ensure(registry({ family: 'B', id: 'b' }))
    expect(listener).toHaveBeenCalledTimes(1)
  })
})

describe('resolving a span’s declared identity', () => {
  it('treats fontId as authoritative', async () => {
    const h = harness()
    h.store.ensure(registry({ family: 'Real', id: 'a' }))
    h.resolveLoad('a')
    await flush()
    // The span's stale family is ignored in favour of the id's real one.
    expect(h.store.resolve({ fontId: 'a', fontFamily: 'Whatever' }))
      .toEqual({ faceId: 'a', family: 'Real', status: 'ready' })
  })

  it('keeps an unknown id missing rather than falling back', () => {
    const h = harness()
    const got = h.store.resolve({ fontId: 'ghost', fontFamily: 'Ghost' })
    expect(got.status).toBe('missing')
    expect(got.faceId).toBe('ghost')
    expect(got.family).toBe('Ghost')
  })

  it('resolves a legacy span by family', async () => {
    // Written before ids existed. Family is the identity that document has.
    const h = harness()
    h.store.ensure(registry({ family: 'Legacy', id: 'legacy-id' }))
    h.resolveLoad('legacy-id')
    await flush()
    expect(h.store.resolve({ fontFamily: 'Legacy' }))
      .toEqual({ faceId: 'legacy-id', family: 'Legacy', status: 'ready' })
  })

  it('keeps an unknown legacy family missing too', () => {
    const h = harness()
    expect(h.store.resolve({ fontFamily: 'Nothing' }).status).toBe('missing')
  })
})

describe('identity consistency', () => {
  it('refuses a span whose id and family disagree', () => {
    const h = harness()
    h.store.ensure(registry({ family: 'Real', id: 'a' }))
    expect(fontIdentityMismatch(h.store, { fontId: 'a', fontFamily: 'Real' })).toBeNull()
    expect(fontIdentityMismatch(h.store, { fontId: 'a', fontFamily: 'Other' }))
      .toContain('but the span stores Other')
  })

  it('has nothing to say about a legacy span or an unknown id', () => {
    // Neither can disagree with a face this store knows.
    const h = harness()
    expect(fontIdentityMismatch(h.store, { fontFamily: 'Legacy' })).toBeNull()
    expect(fontIdentityMismatch(h.store, { fontId: 'ghost', fontFamily: 'Ghost' })).toBeNull()
  })
})

describe('the face list', () => {
  it('carries the label a picker shows, defaulting to the family', () => {
    const h = harness()
    h.store.ensure(registry({ family: 'Fam', id: 'a' }, { family: 'B', id: 'b', label: 'Pretty' }))
    const byId = new Map(h.store.faces().map((f: FontFaceRecord) => [f.id, f.label]))
    expect(byId.get('a')).toBe('Fam')
    expect(byId.get('b')).toBe('Pretty')
  })
})
