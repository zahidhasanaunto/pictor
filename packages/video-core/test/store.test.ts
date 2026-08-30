import { describe, expect, it, vi } from 'vitest'
import { createVideoClip } from '../src/project'
import { createVideoStore } from '../src/store'
import { MICROS_PER_SECOND } from '../src/time'
import { type MediaMetadata, type MediaSource } from '../src/types'

const SOURCE: MediaSource = { kind: 'uri', uri: 'file:///a.mp4' }

function videoClip(seconds: number, id?: string) {
  const metadata: MediaMetadata = { duration: seconds * MICROS_PER_SECOND }
  return createVideoClip('video', SOURCE, metadata, id ? { id } : {})
}

function storeWith(...seconds: number[]) {
  const store = createVideoStore()
  for (const [index, s] of seconds.entries()) {
    store.dispatch({ type: 'clip/add', clip: videoClip(s, `c${index}`) })
  }
  return store
}

describe('createVideoStore', () => {
  it('starts empty, with nothing to undo', () => {
    const state = createVideoStore().getState()
    expect(state.project.clips).toEqual([])
    expect(state.canUndo).toBe(false)
    expect(state.canRedo).toBe(false)
    expect(state.playheadUs).toBe(0)
    expect(state.selection).toEqual([])
  })

  it('notifies subscribers on dispatch and stops after unsubscribe', () => {
    const store = createVideoStore()
    const listener = vi.fn()
    const unsubscribe = store.subscribe(listener)
    store.dispatch({ type: 'clip/add', clip: videoClip(5) })
    expect(listener).toHaveBeenCalledTimes(1)
    unsubscribe()
    store.dispatch({ type: 'clip/add', clip: videoClip(5) })
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('does not notify when a command changes nothing', () => {
    const store = storeWith(5)
    const listener = vi.fn()
    store.subscribe(listener)
    store.dispatch({ type: 'clip/remove', id: 'nope' })
    expect(listener).not.toHaveBeenCalled()
  })

  describe('the playhead', () => {
    it('clamps to the project duration', () => {
      const store = storeWith(5, 5)
      store.seek(20 * MICROS_PER_SECOND)
      expect(store.getState().playheadUs).toBe(10 * MICROS_PER_SECOND)
      store.seek(-1)
      expect(store.getState().playheadUs).toBe(0)
    })

    it('is pulled back when an edit shortens the project under it', () => {
      const store = storeWith(5, 5)
      store.seek(9 * MICROS_PER_SECOND)
      store.dispatch({ type: 'clip/remove', id: 'c1' })
      // The playhead cannot sit past the end of what is left.
      expect(store.getState().playheadUs).toBe(5 * MICROS_PER_SECOND)
    })

    it('is not history: undo restores clips but leaves the playhead alone', () => {
      const store = storeWith(5, 5)
      store.dispatch({ type: 'clip/remove', id: 'c1' })
      store.seek(3 * MICROS_PER_SECOND)
      store.dispatch({ type: 'history/undo' })
      expect(store.getState().project.clips).toHaveLength(2)
      expect(store.getState().playheadUs).toBe(3 * MICROS_PER_SECOND)
    })
  })

  describe('selection', () => {
    it('drops ids whose clips have gone', () => {
      const store = storeWith(5, 5)
      store.select(['c0', 'c1'])
      store.dispatch({ type: 'clip/remove', id: 'c1' })
      expect(store.getState().selection).toEqual(['c0'])
    })

    it('survives undo, because it is not part of the document', () => {
      const store = storeWith(5, 5)
      store.select(['c0'])
      store.dispatch({ type: 'clip/patch', id: 'c0', patch: { opacity: 0.5 } })
      store.dispatch({ type: 'history/undo' })
      expect(store.getState().selection).toEqual(['c0'])
    })
  })

  describe('transactions', () => {
    it('collapse many commands into one undo entry', () => {
      const store = storeWith(10)
      store.transact(() => {
        store.dispatch({ type: 'clip/trim', id: 'c0', sourceIn: 1 * MICROS_PER_SECOND })
        store.dispatch({ type: 'clip/trim', id: 'c0', sourceIn: 2 * MICROS_PER_SECOND })
        store.dispatch({ type: 'clip/trim', id: 'c0', sourceIn: 3 * MICROS_PER_SECOND })
      })
      store.dispatch({ type: 'history/undo' })
      expect(store.getState().project.clips[0]?.sourceIn).toBe(0)
    })

    it('cancel on a throw, leaving the project as it was', () => {
      const store = storeWith(10)
      expect(() =>
        store.transact(() => {
          store.dispatch({ type: 'clip/trim', id: 'c0', sourceIn: 1 * MICROS_PER_SECOND })
          throw new Error('the gesture was interrupted')
        }),
      ).toThrow('the gesture was interrupted')
      expect(store.getState().project.clips[0]?.sourceIn).toBe(0)
      // And it pushed nothing: the next undo reaches past it, to the add that
      // set the store up. A cancelled batch that left an entry behind would
      // make the user press undo twice for one interrupted gesture.
      store.dispatch({ type: 'history/undo' })
      expect(store.getState().project.clips).toHaveLength(0)
    })

    it('nest, so an inner transaction does not close the outer one', () => {
      const store = storeWith(10)
      store.transact(() => {
        store.dispatch({ type: 'clip/patch', id: 'c0', patch: { opacity: 0.5 } })
        store.transact(() => {
          store.dispatch({ type: 'clip/patch', id: 'c0', patch: { opacity: 0.25 } })
        })
        store.dispatch({ type: 'clip/patch', id: 'c0', patch: { opacity: 0.125 } })
      })
      store.dispatch({ type: 'history/undo' })
      expect(store.getState().project.clips[0]?.opacity).toBe(1)
    })
  })

  describe('duplicate', () => {
    it('inserts a copy after the original, with a new id', () => {
      const store = storeWith(5, 5)
      store.duplicate('c0')
      const clips = store.getState().project.clips
      expect(clips.map((c) => c.id)).toEqual(['c0', expect.any(String), 'c1'])
      expect(clips[1]?.id).not.toBe('c0')
      expect(clips[1]?.sourceOut).toBe(clips[0]?.sourceOut)
    })

    it('is one undo entry', () => {
      const store = storeWith(5)
      store.duplicate('c0')
      store.dispatch({ type: 'history/undo' })
      expect(store.getState().project.clips).toHaveLength(1)
    })

    it('ignores an id that is not there', () => {
      const store = storeWith(5)
      store.duplicate('ghost')
      expect(store.getState().project.clips).toHaveLength(1)
    })
  })

  describe('splitting at the playhead', () => {
    it('splits the clip under the playhead', () => {
      const store = storeWith(10)
      store.seek(4 * MICROS_PER_SECOND)
      expect(store.splitAtPlayhead()).toBe(true)
      const clips = store.getState().project.clips
      expect(clips).toHaveLength(2)
      expect(clips[0]?.sourceOut).toBe(4 * MICROS_PER_SECOND)
    })

    it('refuses at a boundary, where a split would make an empty clip', () => {
      const store = storeWith(10)
      store.seek(0)
      expect(store.splitAtPlayhead()).toBe(false)
      expect(store.getState().project.clips).toHaveLength(1)
    })

    it('refuses when the playhead is past the end', () => {
      const store = createVideoStore()
      expect(store.splitAtPlayhead()).toBe(false)
    })
  })
})
