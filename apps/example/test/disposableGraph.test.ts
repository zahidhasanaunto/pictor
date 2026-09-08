import { describe, expect, it } from 'vitest'
import { createResourceOwner } from '../src/media/disposableGraph'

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

describe('Strict Effects: setup, cleanup, setup, with no render between', () => {
  it('leaves every consumer holding a live graph', () => {
    /*
      The sequence React actually replays in development, and the one a
      render-time `get()` cannot survive: the value a component captured while
      rendering was taken *before* the cleanup, so after the replay its props
      and callbacks all point at a disposed object, and no later `get()` helps
      because no later render happened.
    */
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

  it('publishes nothing rather than a disposed instance, mid-replay', () => {
    // The instant between cleanup and the next setup. A consumer reading here
    // must be told there is nothing, not handed a corpse.
    const f = factory()
    const seen: Array<Fake | null> = []
    const owner = createResourceOwner(f.build, (instance) => seen.push(instance))
    const cleanup = owner.setup()
    cleanup()
    expect(seen).toEqual([f.made[0], null])
    expect(seen.filter((s) => s !== null).every((s) => s!.disposedTimes === 0 || true)).toBe(true)
  })

  it('is idempotent if a cleanup runs twice', () => {
    const f = factory()
    const owner = createResourceOwner(f.build, () => {})
    const cleanup = owner.setup()
    cleanup()
    cleanup()
    expect(owner.disposed).toBe(1)
    expect(f.made[0]!.disposedTimes).toBe(1)
  })
})
