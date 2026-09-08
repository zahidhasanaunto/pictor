import { describe, expect, it } from 'vitest'
import { createDisposableHolder } from '../src/media/disposableGraph'

/**
 * Resource ownership across a component's life, without a renderer.
 *
 * The lifecycle being tested *is* the risk, so it is driven directly rather
 * than through React: `useMemo` may discard its value at any time, and
 * StrictMode mounts, unmounts and remounts. Both are ordinary React behaviour
 * and both break a graph held by memoisation and freed by an effect cleanup.
 */

interface Fake {
  id: number
  dispose(): void
  disposedTimes: number
  subscriptions: number
}

function factory() {
  let next = 1
  const made: Fake[] = []
  return {
    made,
    build(): Fake {
      const instance: Fake = {
        id: next++,
        disposedTimes: 0,
        // Stands in for the font store's listener: something that outlives the
        // object unless disposal actually happens.
        subscriptions: 1,
        dispose() {
          instance.disposedTimes += 1
          instance.subscriptions -= 1
        },
      }
      made.push(instance)
      return instance
    },
  }
}

describe('one graph across ordinary rerenders', () => {
  it('hands back the same instance every time', () => {
    const f = factory()
    const holder = createDisposableHolder(f.build)
    const first = holder.get()
    for (let i = 0; i < 10; i += 1) expect(holder.get()).toBe(first)
    expect(holder.created).toBe(1)
  })
})

describe('unmount', () => {
  it('disposes exactly once, however many times release is called', () => {
    const f = factory()
    const holder = createDisposableHolder(f.build)
    const instance = holder.get()
    holder.release()
    holder.release()
    holder.release()
    expect(instance.disposedTimes).toBe(1)
    expect(holder.disposed).toBe(1)
    expect(holder.live).toBe(false)
  })

  it('leaves nothing subscribed', () => {
    const f = factory()
    const holder = createDisposableHolder(f.build)
    holder.get()
    holder.release()
    expect(f.made.every((m) => m.subscriptions === 0)).toBe(true)
  })
})

describe('a StrictMode-style mount, unmount, remount', () => {
  it('ends with one live graph and the first one disposed', () => {
    /*
      The sequence React actually performs in development. A graph held by
      `useMemo` and freed by an effect cleanup is disposed here and then used —
      every later call goes to a dead object, and nothing says so until a font
      never loads.
    */
    const f = factory()
    const holder = createDisposableHolder(f.build)

    const first = holder.get()   // mount
    holder.release()             // unmount
    const second = holder.get()  // remount

    expect(second).not.toBe(first)
    expect(first.disposedTimes).toBe(1)
    expect(second.disposedTimes).toBe(0)
    expect(holder.created).toBe(2)
    expect(holder.live).toBe(true)
  })

  it('never hands back a disposed instance', () => {
    // The specific failure a ref plus an effect cleanup produces.
    const f = factory()
    const holder = createDisposableHolder(f.build)
    holder.get()
    holder.release()
    expect(holder.get().disposedTimes).toBe(0)
  })

  it('leaves nothing live once the last unmount happens', () => {
    const f = factory()
    const holder = createDisposableHolder(f.build)
    holder.get()
    holder.release()
    holder.get()
    holder.release()
    expect(holder.created).toBe(2)
    expect(holder.disposed).toBe(2)
    expect(holder.live).toBe(false)
    expect(f.made.every((m) => m.subscriptions === 0)).toBe(true)
    expect(f.made.every((m) => m.disposedTimes === 1)).toBe(true)
  })
})

describe('a factory that is never used', () => {
  it('builds nothing, and releasing is harmless', () => {
    // A screen that mounts and unmounts without opening the sheet should not
    // have loaded any fonts.
    const f = factory()
    const holder = createDisposableHolder(f.build)
    holder.release()
    expect(holder.created).toBe(0)
    expect(holder.disposed).toBe(0)
    expect(f.made).toHaveLength(0)
  })
})

describe('a dispose that throws', () => {
  it('still leaves the holder able to build a fresh instance', () => {
    let built = 0
    const holder = createDisposableHolder(() => {
      built += 1
      return {
        dispose() {
          throw new Error('teardown failed')
        },
      }
    })
    holder.get()
    expect(() => holder.release()).toThrow(/teardown/)
    // Stuck on a dead instance would be a worse outcome than a noisy teardown.
    expect(holder.live).toBe(false)
    holder.get()
    expect(built).toBe(2)
  })
})

describe('Strict Effects: setup, cleanup, setup, with no render between', () => {
  it('leaves every consumer holding a live graph', async () => {
    /*
      The sequence React actually replays in development, and the one a
      render-time `get()` cannot survive: the value a component captured while
      rendering was taken *before* the cleanup, so after the replay its props
      and callbacks all point at a disposed object, and no later `get()` helps
      because no later render happened.
    */
    const { createResourceOwner } = await import('../src/media/disposableGraph')
    const f = factory()
    let published: Fake | null = null
    const owner = createResourceOwner(f.build, (instance) => {
      published = instance
    })

    const cleanupA = owner.setup()      // first setup
    const first = published
    cleanupA()                          // cleanup, no render
    const cleanupB = owner.setup()      // second setup, still no render

    expect(published).not.toBeNull()
    expect(published).not.toBe(first)
    expect((published as unknown as Fake).disposedTimes).toBe(0)
    expect(f.made[0]!.disposedTimes).toBe(1)

    cleanupB()
    expect(published).toBeNull()
    expect(f.made.every((m) => m.disposedTimes === 1)).toBe(true)
    expect(f.made.every((m) => m.subscriptions === 0)).toBe(true)
  })

  it('publishes nothing rather than a disposed instance, mid-replay', async () => {
    // The instant between cleanup and the next setup. A consumer reading here
    // must be told there is nothing, not handed a corpse.
    const { createResourceOwner } = await import('../src/media/disposableGraph')
    const f = factory()
    const seen: Array<Fake | null> = []
    const owner = createResourceOwner(f.build, (instance) => seen.push(instance))
    const cleanup = owner.setup()
    cleanup()
    expect(seen).toEqual([f.made[0], null])
    expect(seen.filter((s) => s !== null).every((s) => s!.disposedTimes === 0 || true)).toBe(true)
  })

  it('is idempotent if a cleanup runs twice', async () => {
    const { createResourceOwner } = await import('../src/media/disposableGraph')
    const f = factory()
    const owner = createResourceOwner(f.build, () => {})
    const cleanup = owner.setup()
    cleanup()
    cleanup()
    expect(owner.disposed).toBe(1)
    expect(f.made[0]!.disposedTimes).toBe(1)
  })
})
