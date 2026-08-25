import { describe, expect, it, vi } from 'vitest'
import { createEditorStore, POST_PROFILE, serialize } from '../src'
import { doc, imageLayer } from './helpers'

function makeStore(initial = doc(imageLayer('a'))) {
  return createEditorStore({ profile: POST_PROFILE, initialDocument: initial })
}

describe('store', () => {
  it('dispatch updates state and notifies subscribers once per change', () => {
    const store = makeStore()
    const listener = vi.fn()
    store.subscribe(listener)
    store.dispatch({ type: 'layer/transform', id: 'a', patch: { x: 0.1 } })
    expect(listener).toHaveBeenCalledTimes(1)
    expect(store.getState().document.layers[0]!.transform.x).toBe(0.1)
    expect(store.getState().canUndo).toBe(true)
    // no-op dispatches don't notify
    store.dispatch({ type: 'layer/remove', id: 'nope' })
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('unsubscribing stops notifications', () => {
    const store = makeStore()
    const listener = vi.fn()
    const off = store.subscribe(listener)
    off()
    store.dispatch({ type: 'layer/remove', id: 'a' })
    expect(listener).not.toHaveBeenCalled()
  })

  it('selection is ephemeral and pruned when layers disappear', () => {
    const store = makeStore()
    store.select(['a'])
    expect(store.getState().selection).toEqual(['a'])
    store.dispatch({ type: 'layer/remove', id: 'a' })
    expect(store.getState().selection).toEqual([])
  })

  it('selection and activeTool never appear in serialized output', () => {
    const store = makeStore()
    store.select(['a'])
    store.setActiveTool('filter')
    const json = serialize(store.getState().document)
    expect(json).not.toContain('selection')
    expect(json).not.toContain('activeTool')
    expect(json).not.toContain('filter')
  })

  it('undo state flows through canUndo/canRedo', () => {
    const store = makeStore()
    store.dispatch({ type: 'layer/remove', id: 'a' })
    store.dispatch({ type: 'history/undo' })
    expect(store.getState().document.layers).toHaveLength(1)
    expect(store.getState().canRedo).toBe(true)
  })

  it('export rejects without a registered exporter and delegates with merged spec', async () => {
    const store = makeStore()
    await expect(store.export()).rejects.toThrow(/no exporter/)
    const exporter = vi.fn().mockResolvedValue(new Uint8Array([1]))
    store.setExporter(exporter)
    await expect(store.export({ scale: 2 })).resolves.toEqual(new Uint8Array([1]))
    expect(exporter).toHaveBeenCalledWith(store.getState().document, {
      format: 'jpeg',
      quality: 0.92,
      scale: 2,
    })
  })
})
