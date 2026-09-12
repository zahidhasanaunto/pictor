import { describe, expect, it } from 'vitest'
import { createDocumentFromSource, createEditorStore, POST_PROFILE } from '@pictor-sdk/core'
import { rendererForStore } from '../src/rendererStore'

function makeStore() {
  return createEditorStore({
    profile: POST_PROFILE,
    initialDocument: createDocumentFromSource(
      POST_PROFILE,
      { uri: 'test://photo' },
      { width: 100, height: 100 },
    ),
  })
}

// Regression: the LUT filter strip renders OUTSIDE <EditorCanvas/> but must
// reach the same renderer instance the canvas draws with (shared caches).
// Renderer identity is therefore keyed by the editor store, not by React
// context position.
describe('rendererForStore', () => {
  it('returns the same renderer for the same store (canvas and panels share)', () => {
    const store = makeStore()
    const create = (registry: unknown) => ({ registry })
    const a = rendererForStore(store, create)
    const b = rendererForStore(store, create)
    expect(a).toBe(b)
    expect(a.registry).toBe(store.registry)
  })

  it('creates independent renderers for independent stores', () => {
    const create = (registry: unknown) => ({ registry })
    expect(rendererForStore(makeStore(), create)).not.toBe(
      rendererForStore(makeStore(), create),
    )
  })

  it('creates the renderer once, not per lookup', () => {
    const store = makeStore()
    let calls = 0
    const create = () => ({ n: ++calls })
    rendererForStore(store, create)
    rendererForStore(store, create)
    expect(calls).toBe(1)
  })
})
