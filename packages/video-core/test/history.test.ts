import { describe, expect, it } from 'vitest'
import { createVideoHistory, sequenceDuration, VIDEO_HISTORY_CAP } from '../src'
import { clip, overlay, project, SEC } from './helpers'

const base = () => project({ clips: [clip('a', 4)] })

describe('undo and redo', () => {
  it('reports whether a command changed anything', () => {
    const history = createVideoHistory(base())
    expect(history.apply({ type: 'clip/add', clip: clip('b', 2) })).toBe(true)
    expect(history.apply({ type: 'clip/remove', id: 'nope' })).toBe(false)
  })

  it('steps back and forward through changes', () => {
    const history = createVideoHistory(base())
    history.apply({ type: 'clip/add', clip: clip('b', 2) })
    history.apply({ type: 'clip/add', clip: clip('c', 3) })
    expect(history.present.clips).toHaveLength(3)

    history.apply({ type: 'history/undo' })
    expect(history.present.clips).toHaveLength(2)
    history.apply({ type: 'history/undo' })
    expect(history.present.clips).toHaveLength(1)
    expect(history.canUndo).toBe(false)

    history.apply({ type: 'history/redo' })
    expect(history.present.clips).toHaveLength(2)
  })

  it('drops the redo stack once a new change is made', () => {
    const history = createVideoHistory(base())
    history.apply({ type: 'clip/add', clip: clip('b', 2) })
    history.apply({ type: 'history/undo' })
    expect(history.canRedo).toBe(true)
    history.apply({ type: 'clip/add', clip: clip('c', 3) })
    expect(history.canRedo).toBe(false)
  })

  it('does nothing at either end', () => {
    const history = createVideoHistory(base())
    expect(history.apply({ type: 'history/undo' })).toBe(false)
    expect(history.apply({ type: 'history/redo' })).toBe(false)
  })

  it('records nothing for a command that changed nothing', () => {
    const history = createVideoHistory(base())
    history.apply({ type: 'clip/reorder', id: 'a', to: 0 })
    expect(history.canUndo).toBe(false)
  })
})

describe('batches', () => {
  it('collapse many commands into one entry', () => {
    // A trim drag dispatches continuously; it should cost one undo.
    const history = createVideoHistory(base())
    history.apply({ type: 'history/beginBatch', label: 'trim' })
    for (const out of [3.5, 3, 2.5, 2]) {
      history.apply({ type: 'clip/trim', id: 'a', sourceOut: out * SEC })
    }
    history.apply({ type: 'history/endBatch' })
    expect(sequenceDuration(history.present)).toBe(2 * SEC)

    history.apply({ type: 'history/undo' })
    expect(sequenceDuration(history.present)).toBe(4 * SEC)
    expect(history.canUndo).toBe(false)
  })

  it('nest, and only the outermost records', () => {
    const history = createVideoHistory(base())
    history.apply({ type: 'history/beginBatch' })
    history.apply({ type: 'clip/add', clip: clip('b', 2) })
    history.apply({ type: 'history/beginBatch' })
    history.apply({ type: 'clip/add', clip: clip('c', 3) })
    history.apply({ type: 'history/endBatch' })
    history.apply({ type: 'clip/add', clip: clip('d', 1) })
    history.apply({ type: 'history/endBatch' })

    expect(history.present.clips).toHaveLength(4)
    history.apply({ type: 'history/undo' })
    expect(history.present.clips).toHaveLength(1)
  })

  it('record nothing when the batch changed nothing', () => {
    // Compared by reference at open and close, which is why a batch that only
    // dispatched no-ops leaves no entry behind.
    const history = createVideoHistory(base())
    history.apply({ type: 'history/beginBatch' })
    history.apply({ type: 'clip/remove', id: 'nope' })
    history.apply({ type: 'history/endBatch' })
    expect(history.canUndo).toBe(false)
  })

  it('cancel restores the state the batch opened with', () => {
    const history = createVideoHistory(base())
    history.apply({ type: 'history/beginBatch' })
    history.apply({ type: 'overlay/add', overlay: overlay('o', 0, SEC) })
    history.apply({ type: 'clip/add', clip: clip('b', 2) })
    expect(history.apply({ type: 'history/cancelBatch' })).toBe(true)

    expect(history.present.clips).toHaveLength(1)
    expect(history.present.overlays).toHaveLength(0)
    // …and leaves nothing to undo, because nothing happened.
    expect(history.canUndo).toBe(false)
  })

  it('cancel from a nested depth unwinds the whole thing', () => {
    const history = createVideoHistory(base())
    history.apply({ type: 'history/beginBatch' })
    history.apply({ type: 'history/beginBatch' })
    history.apply({ type: 'clip/add', clip: clip('b', 2) })
    history.apply({ type: 'history/cancelBatch' })
    expect(history.present.clips).toHaveLength(1)
    // The depth is fully unwound, so a later command records normally.
    history.apply({ type: 'clip/add', clip: clip('c', 1) })
    expect(history.canUndo).toBe(true)
  })

  it('refuse to undo mid-gesture', () => {
    // Undoing into a half-applied drag would leave the interaction operating on
    // a state the user never saw.
    const history = createVideoHistory(base())
    history.apply({ type: 'clip/add', clip: clip('b', 2) })
    history.apply({ type: 'history/beginBatch' })
    expect(history.apply({ type: 'history/undo' })).toBe(false)
    expect(history.present.clips).toHaveLength(2)
  })

  it('ignore an end or cancel with no batch open', () => {
    const history = createVideoHistory(base())
    expect(history.apply({ type: 'history/endBatch' })).toBe(false)
    expect(history.apply({ type: 'history/cancelBatch' })).toBe(false)
  })
})

describe('the past stack is capped', () => {
  it('keeps the most recent entries and forgets the oldest', () => {
    const history = createVideoHistory(base(), 5)
    for (let i = 0; i < 20; i++) history.apply({ type: 'clip/add', clip: clip(`c${i}`, 1) })
    let undos = 0
    while (history.canUndo) {
      history.apply({ type: 'history/undo' })
      undos++
    }
    expect(undos).toBe(5)
  })

  it('has a documented default', () => {
    expect(VIDEO_HISTORY_CAP).toBe(100)
  })
})

describe('history/establish — the document a session starts from', () => {
  const a = clip('a', 6)
  const b = clip('b', 4)

  it('leaves nothing to undo, so opening an editor is not an edit', () => {
    const history = createVideoHistory(project())
    history.apply({ type: 'history/establish', project: project({ clips: [a, b] }) })
    expect(history.present.clips).toHaveLength(2)
    expect(history.canUndo).toBe(false)
    expect(history.canRedo).toBe(false)
  })

  it('discards earlier history rather than letting undo cross the boundary', () => {
    /*
      The failure this prevents: intake added one clip per command, so Undo
      immediately after opening walked back into a document holding some of the
      chosen clips and not others — a state nobody asked for and that no edit
      could have produced.
    */
    const history = createVideoHistory(project({ clips: [a] }))
    history.apply({ type: 'clip/remove', id: 'a' })
    expect(history.canUndo).toBe(true)

    history.apply({ type: 'history/establish', project: project({ clips: [a, b] }) })
    expect(history.canUndo).toBe(false)
    expect(history.apply({ type: 'history/undo' })).toBe(false)
    expect(history.present.clips.map((c) => c.id)).toEqual(['a', 'b'])
  })

  it('keeps every later edit undoable, back to the established document', () => {
    const history = createVideoHistory(project())
    history.apply({ type: 'history/establish', project: project({ clips: [a, b] }) })
    history.apply({ type: 'clip/remove', id: 'b' })
    expect(history.canUndo).toBe(true)
    expect(history.present.clips).toHaveLength(1)

    history.apply({ type: 'history/undo' })
    expect(history.present.clips.map((c) => c.id)).toEqual(['a', 'b'])
    // ...and no further, because that is where the document began.
    expect(history.canUndo).toBe(false)
  })

  it('refuses mid-gesture, like undo, rather than establishing a half-applied drag', () => {
    const history = createVideoHistory(project({ clips: [a] }))
    history.apply({ type: 'history/beginBatch' })
    expect(
      history.apply({ type: 'history/establish', project: project({ clips: [b] }) }),
    ).toBe(false)
    expect(history.present.clips.map((c) => c.id)).toEqual(['a'])
  })
})
