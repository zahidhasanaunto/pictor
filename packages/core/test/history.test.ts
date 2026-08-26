import { describe, expect, it } from 'vitest'
import { createHistory } from '../src'
import { doc, imageLayer } from './helpers'

describe('history', () => {
  it('undo/redo round-trips a command', () => {
    const h = createHistory(doc())
    const layer = imageLayer('a')
    h.apply({ type: 'layer/add', layer })
    expect(h.present.layers).toHaveLength(1)
    expect(h.canUndo).toBe(true)

    h.apply({ type: 'history/undo' })
    expect(h.present.layers).toHaveLength(0)
    expect(h.canRedo).toBe(true)

    h.apply({ type: 'history/redo' })
    expect(h.present.layers).toHaveLength(1)
    expect(h.canRedo).toBe(false)
  })

  it('undo/redo with empty stacks are safe no-ops', () => {
    const h = createHistory(doc())
    expect(h.apply({ type: 'history/undo' })).toBe(false)
    expect(h.apply({ type: 'history/redo' })).toBe(false)
  })

  it('a begin/endBatch gesture of 50 transforms is one undo step', () => {
    const h = createHistory(doc(imageLayer('a')))
    h.apply({ type: 'history/beginBatch', label: 'drag' })
    for (let i = 1; i <= 50; i++) {
      h.apply({ type: 'layer/transform', id: 'a', patch: { x: i / 100 } })
    }
    h.apply({ type: 'history/endBatch' })
    expect(h.present.layers[0]!.transform.x).toBe(0.5)

    h.apply({ type: 'history/undo' })
    expect(h.present.layers[0]!.transform.x).toBe(0.5 /* IDENTITY.x */)
    expect(h.canUndo).toBe(false) // exactly one step was recorded

    h.apply({ type: 'history/redo' })
    expect(h.present.layers[0]!.transform.x).toBe(0.5)
  })

  it('a batch with no effective change records nothing', () => {
    const h = createHistory(doc(imageLayer('a')))
    h.apply({ type: 'history/beginBatch' })
    h.apply({ type: 'history/endBatch' })
    expect(h.canUndo).toBe(false)
  })

  it('nested batches commit once at the outermost end', () => {
    const h = createHistory(doc(imageLayer('a')))
    h.apply({ type: 'history/beginBatch' })
    h.apply({ type: 'history/beginBatch' })
    h.apply({ type: 'layer/transform', id: 'a', patch: { x: 0.1 } })
    h.apply({ type: 'history/endBatch' })
    h.apply({ type: 'layer/transform', id: 'a', patch: { x: 0.2 } })
    h.apply({ type: 'history/endBatch' })
    h.apply({ type: 'history/undo' })
    expect(h.present.layers[0]!.transform.x).toBe(0.5)
    expect(h.canUndo).toBe(false)
  })

  it('cancelBatch restores the opening state without creating history', () => {
    const h = createHistory(doc(imageLayer('a')))
    h.apply({ type: 'history/beginBatch', label: 'tool session' })
    h.apply({ type: 'layer/transform', id: 'a', patch: { x: 0.9, scale: 3 } })
    expect(h.apply({ type: 'history/cancelBatch' })).toBe(true)
    expect(h.present.layers[0]!.transform.x).toBe(0.5)
    expect(h.present.layers[0]!.transform.scale).toBe(1)
    expect(h.canUndo).toBe(false)
    expect(h.canRedo).toBe(false)
  })

  it('cancelBatch closes nested batches and is safe without a batch', () => {
    const h = createHistory(doc(imageLayer('a')))
    expect(h.apply({ type: 'history/cancelBatch' })).toBe(false)
    h.apply({ type: 'history/beginBatch' })
    h.apply({ type: 'history/beginBatch' })
    h.apply({ type: 'layer/transform', id: 'a', patch: { x: 0.2 } })
    h.apply({ type: 'history/cancelBatch' })
    h.apply({ type: 'history/endBatch' })
    expect(h.present.layers[0]!.transform.x).toBe(0.5)
    expect(h.canUndo).toBe(false)
  })

  it('redo stack clears on a new command', () => {
    const h = createHistory(doc())
    h.apply({ type: 'layer/add', layer: imageLayer('a') })
    h.apply({ type: 'layer/add', layer: imageLayer('b') })
    h.apply({ type: 'history/undo' })
    expect(h.canRedo).toBe(true)
    h.apply({ type: 'layer/add', layer: imageLayer('c') })
    expect(h.canRedo).toBe(false)
    expect(h.present.layers.map((l) => l.id)).toEqual(['a', 'c'])
  })

  it('no-op commands do not pollute history', () => {
    const h = createHistory(doc(imageLayer('a')))
    h.apply({ type: 'layer/remove', id: 'does-not-exist' })
    expect(h.canUndo).toBe(false)
  })

  it('caps the past stack', () => {
    const h = createHistory(doc(), 10)
    for (let i = 0; i < 25; i++) {
      h.apply({ type: 'layer/add', layer: imageLayer(`l${i}`) })
    }
    let undos = 0
    while (h.apply({ type: 'history/undo' })) undos++
    expect(undos).toBe(10)
  })

  it('ignores undo/redo mid-batch', () => {
    const h = createHistory(doc(imageLayer('a')))
    h.apply({ type: 'layer/transform', id: 'a', patch: { x: 0.1 } })
    h.apply({ type: 'history/beginBatch' })
    h.apply({ type: 'layer/transform', id: 'a', patch: { x: 0.9 } })
    expect(h.apply({ type: 'history/undo' })).toBe(false)
    h.apply({ type: 'history/endBatch' })
    expect(h.present.layers[0]!.transform.x).toBe(0.9)
  })
})
