import { describe, expect, it } from 'vitest'
import { createEditorStore } from '../src/store'
import { createDocument } from '../src/document'
import {
  createTextDraft,
  isBlankText,
  patchTextSpan,
  resolveTextSession,
  textValueOf,
} from '../src/textSession'
import { STORY_PROFILE, type Layer, type TextLayerData } from '../src/types'

/**
 * The text tool's transaction, exercised through the real store and reducer.
 *
 * These model exactly what the composer does — open a batch, add or edit,
 * finish — because the thing under test is what lands in history, and history
 * is the reducer's, not the component's.
 */
function editor() {
  const store = createEditorStore({
    profile: STORY_PROFILE,
    initialDocument: createDocument({ size: { width: 1080, height: 1920 } }),
  })
  const d = store.dispatch
  const doc = () => store.getState().document
  const textLayers = () => doc().layers.filter((l) => l.type === 'text')
  const valueOf = (id: string) => {
    const layer = doc().layers.find((l) => l.id === id)
    return layer ? textValueOf(layer.data as TextLayerData) : undefined
  }

  /** What ToolPanelHost does when a tool with a panel activates. */
  const open = () => d({ type: 'history/beginBatch', label: 'text' })

  /** Everything the composer needs, matching the real session flow. */
  function session(selection: string[] = []) {
    const resolved = resolveTextSession(doc().layers, selection)
    let id = resolved.layerId
    if (resolved.kind === 'draft') {
      const draft = createTextDraft(STORY_PROFILE)
      id = draft.id
      d({ type: 'layer/add', layer: draft })
    }
    const layerId = id!
    return {
      layerId,
      kind: resolved.kind,
      type(value: string) {
        const layer = doc().layers.find((l) => l.id === layerId)!
        const patched = patchTextSpan(layer.data as TextLayerData, { text: value })
        d({ type: 'layer/patchData', id: layerId, patch: { spans: patched.spans } })
      },
      style(patch: Record<string, unknown>) {
        const layer = doc().layers.find((l) => l.id === layerId)!
        const patched = patchTextSpan(layer.data as TextLayerData, patch)
        d({ type: 'layer/patchData', id: layerId, patch: { spans: patched.spans } })
      },
      /**
       * Done. A draft that ended blank is discarded by *cancelling* the batch
       * rather than removing the layer and committing: `endBatch` compares the
       * opening and closing documents by identity, so add-then-remove still
       * pushes an entry even though the content is unchanged. Cancelling
       * restores the opening document exactly and records nothing.
       */
      done() {
        if (resolved.kind === 'draft' && isBlankText(valueOf(layerId) ?? '')) {
          d({ type: 'history/cancelBatch' })
          return
        }
        d({ type: 'history/endBatch' })
      },
      cancel() {
        d({ type: 'history/cancelBatch' })
      },
    }
  }

  return { store, d, doc, textLayers, valueOf, open, session }
}

function seededWithText(value = 'hello'): { e: ReturnType<typeof editor>; id: string } {
  const e = editor()
  const layer: Layer = {
    ...createTextDraft(STORY_PROFILE, 'seed-text'),
  }
  ;(layer.data as TextLayerData).spans[0]!.text = value
  e.d({ type: 'layer/add', layer })
  return { e, id: layer.id }
}

describe('new text', () => {
  it('activation creates exactly one draft', () => {
    const e = editor()
    e.open()
    e.session()
    expect(e.textLayers()).toHaveLength(1)
  })

  it('typing does not create multiple undo entries', () => {
    const e = editor()
    const before = e.store.getState().canUndo
    e.open()
    const s = e.session()
    for (const value of ['h', 'he', 'hel', 'hell', 'hello']) s.type(value)
    s.done()
    expect(before).toBe(false)
    expect(e.store.getState().canUndo).toBe(true)
    e.d({ type: 'history/undo' })
    expect(e.textLayers()).toHaveLength(0)
    expect(e.store.getState().canUndo).toBe(false)
  })

  it('Cancel removes the draft', () => {
    const e = editor()
    e.open()
    const s = e.session()
    s.type('hello')
    s.cancel()
    expect(e.textLayers()).toHaveLength(0)
    expect(e.store.getState().canUndo).toBe(false)
  })

  it('Done retains non-empty text', () => {
    const e = editor()
    e.open()
    const s = e.session()
    s.type('hello')
    s.done()
    expect(e.textLayers()).toHaveLength(1)
    expect(e.valueOf(s.layerId)).toBe('hello')
  })

  it('Done with blank text removes the draft', () => {
    for (const blank of ['', '   ', '\n\t']) {
      const e = editor()
      e.open()
      const s = e.session()
      s.type(blank)
      s.done()
      expect(e.textLayers()).toHaveLength(0)
    }
  })

  it('a session that types nothing creates no history', () => {
    const e = editor()
    e.open()
    const s = e.session()
    s.done()
    expect(e.textLayers()).toHaveLength(0)
    expect(e.store.getState().canUndo).toBe(false)
  })

  it('undo after Done removes the text and redo restores it', () => {
    const e = editor()
    e.open()
    const s = e.session()
    s.type('hello')
    s.done()

    e.d({ type: 'history/undo' })
    expect(e.textLayers()).toHaveLength(0)

    e.d({ type: 'history/redo' })
    expect(e.textLayers()).toHaveLength(1)
    expect(e.valueOf(s.layerId)).toBe('hello')
  })

  it('styling during the draft session stays in the same entry', () => {
    const e = editor()
    e.open()
    const s = e.session()
    s.type('hello')
    s.style({ color: '#ff0000' })
    s.style({ fontSize: 0.12 })
    s.style({ fontFamily: 'Serif' })
    s.done()
    e.d({ type: 'history/undo' })
    expect(e.textLayers()).toHaveLength(0)
    expect(e.store.getState().canUndo).toBe(false)
  })
})

describe('existing text', () => {
  it('edits the same id and never duplicates', () => {
    const { e, id } = seededWithText()
    e.open()
    const s = e.session([id])
    expect(s.kind).toBe('existing')
    expect(s.layerId).toBe(id)
    s.type('hello world')
    s.done()
    expect(e.textLayers()).toHaveLength(1)
    expect(e.textLayers()[0]!.id).toBe(id)
  })

  it('collapses many typing and style updates into one undo entry', () => {
    const { e, id } = seededWithText('a')
    e.open()
    const s = e.session([id])
    for (const value of ['ab', 'abc', 'abcd']) s.type(value)
    s.style({ color: '#00ff00' })
    s.style({ fontSize: 0.2 })
    s.done()

    expect(e.valueOf(id)).toBe('abcd')
    e.d({ type: 'history/undo' })
    expect(e.valueOf(id)).toBe('a')
    // exactly one entry: the only remaining past state is the seeded add
    e.d({ type: 'history/undo' })
    expect(e.textLayers()).toHaveLength(0)
  })

  it('Cancel restores content, styling and transform exactly', () => {
    const { e, id } = seededWithText('original')
    const before = JSON.parse(JSON.stringify(e.doc().layers.find((l) => l.id === id)))
    e.open()
    const s = e.session([id])
    s.type('changed')
    s.style({ color: '#123456', fontSize: 0.21, fontFamily: 'Serif' })
    e.d({ type: 'layer/transform', id, patch: { x: 0.1, rotation: 0.4 } })
    s.cancel()
    expect(e.doc().layers.find((l) => l.id === id)).toEqual(before)
  })

  it('Done preserves the layer id and its transform', () => {
    const { e, id } = seededWithText('keep')
    const transform = e.doc().layers.find((l) => l.id === id)!.transform
    e.open()
    const s = e.session([id])
    s.type('kept')
    s.done()
    const after = e.doc().layers.find((l) => l.id === id)!
    expect(after.id).toBe(id)
    expect(after.transform).toEqual(transform)
  })

  it('undo/redo round-trips complete content and style', () => {
    const { e, id } = seededWithText('before')
    e.open()
    const s = e.session([id])
    s.type('after')
    s.style({ color: '#abcdef', fontSize: 0.15 })
    s.done()
    const edited = JSON.parse(JSON.stringify(e.doc().layers.find((l) => l.id === id)))

    e.d({ type: 'history/undo' })
    const undone = e.doc().layers.find((l) => l.id === id)!
    expect(textValueOf(undone.data as TextLayerData)).toBe('before')
    expect((undone.data as TextLayerData).spans[0]!.color).toBe('#ffffff')

    e.d({ type: 'history/redo' })
    expect(e.doc().layers.find((l) => l.id === id)).toEqual(edited)
  })

  it('emptying an existing layer does not delete it', () => {
    // only a *draft* is removed for being blank; emptying an existing layer is
    // an ordinary edit the user can undo
    const { e, id } = seededWithText('something')
    e.open()
    const s = e.session([id])
    s.type('')
    s.done()
    expect(e.textLayers()).toHaveLength(1)
    e.d({ type: 'history/undo' })
    expect(e.valueOf(id)).toBe('something')
  })

  it('a session that changes nothing creates no history', () => {
    const { e, id } = seededWithText('same')
    const undoDepthBefore = e.store.getState().canUndo
    e.open()
    e.session([id])
    e.d({ type: 'history/endBatch' })
    expect(undoDepthBefore).toBe(true)
    e.d({ type: 'history/undo' })
    // one undo takes us past the seeded add, proving the session added nothing
    expect(e.textLayers()).toHaveLength(0)
  })
})

describe('lifecycle', () => {
  it('an unfinished session rolls back on unmount', () => {
    const e = editor()
    e.open()
    const s = e.session()
    s.type('half typed')
    // ToolPanelHost's unmount path
    s.cancel()
    expect(e.textLayers()).toHaveLength(0)
    expect(e.store.getState().canUndo).toBe(false)
  })

  it('repeated open/close does not leak batch depth', () => {
    const e = editor()
    for (let i = 0; i < 5; i++) {
      e.open()
      const s = e.session()
      s.type(`round ${i}`)
      s.done()
    }
    expect(e.textLayers()).toHaveLength(5)
    // exactly five entries: five undos empty the document
    for (let i = 0; i < 5; i++) e.d({ type: 'history/undo' })
    expect(e.textLayers()).toHaveLength(0)
    expect(e.store.getState().canUndo).toBe(false)
  })

  it('cancel then reopen starts clean', () => {
    const e = editor()
    e.open()
    e.session().type('discarded')
    e.d({ type: 'history/cancelBatch' })

    e.open()
    const s = e.session()
    expect(s.kind).toBe('draft')
    s.type('kept')
    s.done()
    expect(e.textLayers()).toHaveLength(1)
    expect(e.valueOf(s.layerId)).toBe('kept')
  })

  it('a stale layer id cannot modify a later session', () => {
    const e = editor()
    e.open()
    const first = e.session()
    first.type('one')
    first.cancel()

    e.open()
    const second = e.session()
    second.type('two')
    // the cancelled draft's id is gone; patching it must be a harmless no-op
    e.d({ type: 'layer/patchData', id: first.layerId, patch: { align: 'left' } })
    second.done()
    expect(e.textLayers()).toHaveLength(1)
    expect(e.valueOf(second.layerId)).toBe('two')
  })
})
