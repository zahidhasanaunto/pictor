import { describe, expect, it, vi } from 'vitest'
import { createVideoClip, createVideoProject } from '../src/project'
import { createVideoStore } from '../src/store'
import { trimTo } from '../src/geometry'

/**
 * A batch closed by `dispatch` must leave the store able to say so.
 *
 * `history/endBatch` pushes the pre-batch project onto the past. It changes what
 * undo can do without changing the *present* project, and `dispatch` used to
 * return early on exactly that shape — no project movement, nothing applied — so
 * `canUndo` was never recomputed. The edit was in the history and the store said
 * there was nothing to undo.
 *
 * Every gesture that opens a batch through the store hit this: a trim drag, the
 * Speed band's Done, a reorder drop. `transact` did not, because it calls
 * `history.apply` and `refresh` itself and never goes through `dispatch` — which
 * is why the bug survived a suite with batching tests in it.
 */

const project = () =>
  createVideoProject({
    clips: [
      createVideoClip('video', { kind: 'uri', uri: 'file:///a.mp4' }, { duration: 4_000_000 }),
      createVideoClip('video', { kind: 'uri', uri: 'file:///b.mp4' }, { duration: 6_000_000 }),
    ],
  })

describe('a batch opened and closed through dispatch', () => {
  it('leaves canUndo true', () => {
    const store = createVideoStore(project())
    const clip = store.getState().project.clips[0]!

    store.dispatch({ type: 'history/beginBatch' })
    store.dispatch({
      type: 'clip/trim',
      id: clip.id,
      ...trimTo(clip, 'right', clip.sourceOut - 500_000),
    })
    store.dispatch({ type: 'history/endBatch' })

    expect(store.getState().canUndo).toBe(true)
  })

  it('records one entry for a whole drag', () => {
    const store = createVideoStore(project())
    const clip = store.getState().project.clips[0]!
    const before = store.getState().project

    store.dispatch({ type: 'history/beginBatch' })
    for (let i = 1; i <= 20; i += 1) {
      store.dispatch({
        type: 'clip/trim',
        id: clip.id,
        ...trimTo(clip, 'right', clip.sourceOut - i * 50_000),
      })
    }
    store.dispatch({ type: 'history/endBatch' })

    store.dispatch({ type: 'history/undo' })
    expect(store.getState().project).toEqual(before)
    expect(store.getState().canUndo).toBe(false)
  })

  it('notifies subscribers, so a disabled Undo button re-enables', () => {
    // The visible symptom: undo stayed greyed out after a trim, and pressing it
    // did nothing, because React was never told the flag had moved.
    const store = createVideoStore(project())
    const clip = store.getState().project.clips[0]!
    store.dispatch({ type: 'history/beginBatch' })
    store.dispatch({
      type: 'clip/trim',
      id: clip.id,
      ...trimTo(clip, 'right', clip.sourceOut - 500_000),
    })

    const listener = vi.fn()
    store.subscribe(listener)
    store.dispatch({ type: 'history/endBatch' })

    expect(listener).toHaveBeenCalled()
  })

  it('leaves canUndo false when a cancelled batch changed nothing', () => {
    const store = createVideoStore(project())
    const clip = store.getState().project.clips[0]!
    store.dispatch({ type: 'history/beginBatch' })
    store.dispatch({
      type: 'clip/trim',
      id: clip.id,
      ...trimTo(clip, 'right', clip.sourceOut - 500_000),
    })
    store.dispatch({ type: 'history/cancelBatch' })

    expect(store.getState().canUndo).toBe(false)
    expect(store.getState().project.clips[0]!.sourceOut).toBe(4_000_000)
  })

  it('leaves canUndo false for a batch that made no edit', () => {
    // Opening the Speed band and pressing Done without moving the slider.
    const store = createVideoStore(project())
    store.dispatch({ type: 'history/beginBatch' })
    store.dispatch({ type: 'history/endBatch' })
    expect(store.getState().canUndo).toBe(false)
  })

  it('reports canRedo after undoing a batched edit', () => {
    const store = createVideoStore(project())
    const clip = store.getState().project.clips[0]!
    store.dispatch({ type: 'history/beginBatch' })
    store.dispatch({
      type: 'clip/trim',
      id: clip.id,
      ...trimTo(clip, 'right', clip.sourceOut - 500_000),
    })
    store.dispatch({ type: 'history/endBatch' })
    store.dispatch({ type: 'history/undo' })

    expect(store.getState().canRedo).toBe(true)
    store.dispatch({ type: 'history/redo' })
    expect(store.getState().project.clips[0]!.sourceOut).toBe(3_500_000)
  })
})

describe('the same guarantee through transact', () => {
  it('was always correct, and still is', () => {
    // `transact` never took the broken path. Pinned so a fix to `dispatch`
    // cannot regress the route that already worked.
    const store = createVideoStore(project())
    const clip = store.getState().project.clips[0]!
    store.transact(() => {
      store.dispatch({
        type: 'clip/trim',
        id: clip.id,
        ...trimTo(clip, 'right', clip.sourceOut - 500_000),
      })
    })
    expect(store.getState().canUndo).toBe(true)
  })
})

describe('dispatch still ignores commands that change nothing', () => {
  it('does not notify for a no-op edit', () => {
    const store = createVideoStore(project())
    const listener = vi.fn()
    store.subscribe(listener)
    store.dispatch({ type: 'clip/remove', id: 'nonexistent' })
    expect(listener).not.toHaveBeenCalled()
  })

  it('does not notify for an undo with nothing to undo', () => {
    const store = createVideoStore(project())
    const listener = vi.fn()
    store.subscribe(listener)
    store.dispatch({ type: 'history/undo' })
    expect(listener).not.toHaveBeenCalled()
  })
})

describe('a batch whose net effect is nothing', () => {
  it('records no entry, even though every step made a new project', () => {
    // A reorder dragged away and back, a trim handle pulled out and returned.
    // Each intermediate command produced a fresh object, so a reference
    // comparison at the end says "changed" and hands the user an undo step that
    // visibly does nothing.
    const store = createVideoStore(project())
    const clip = store.getState().project.clips[0]!

    store.dispatch({ type: 'history/beginBatch' })
    store.dispatch({
      type: 'clip/trim',
      id: clip.id,
      ...trimTo(clip, 'right', clip.sourceOut - 500_000),
    })
    store.dispatch({
      type: 'clip/trim',
      id: clip.id,
      ...trimTo(clip, 'right', clip.sourceOut),
    })
    store.dispatch({ type: 'history/endBatch' })

    expect(store.getState().project.clips[0]!.sourceOut).toBe(4_000_000)
    expect(store.getState().canUndo).toBe(false)
  })

  it('still records a batch that did move something', () => {
    // The other half of the rule: structural comparison must not swallow a real
    // edit that happens to touch the same field twice.
    const store = createVideoStore(project())
    const clip = store.getState().project.clips[0]!
    store.dispatch({ type: 'history/beginBatch' })
    store.dispatch({
      type: 'clip/trim',
      id: clip.id,
      ...trimTo(clip, 'right', clip.sourceOut - 500_000),
    })
    store.dispatch({
      type: 'clip/trim',
      id: clip.id,
      ...trimTo(clip, 'right', clip.sourceOut - 800_000),
    })
    store.dispatch({ type: 'history/endBatch' })
    expect(store.getState().canUndo).toBe(true)
  })
})
