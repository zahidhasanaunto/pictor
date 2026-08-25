import { describe, expect, it } from 'vitest'
import { reduce, type Command, type ImageLayerData, type Layer } from '../src'
import { deepFreeze, doc, imageLayer } from './helpers'

describe('reduce', () => {
  it('layer/add appends by default and inserts at index', () => {
    const base = doc(imageLayer('a'))
    const b = imageLayer('b')
    expect(reduce(base, { type: 'layer/add', layer: b }).layers.map((l) => l.id)).toEqual(['a', 'b'])
    expect(reduce(base, { type: 'layer/add', layer: b, at: 0 }).layers.map((l) => l.id)).toEqual([
      'b',
      'a',
    ])
    // out-of-range index clamps
    expect(reduce(base, { type: 'layer/add', layer: b, at: 99 }).layers.map((l) => l.id)).toEqual([
      'a',
      'b',
    ])
  })

  it('layer/remove removes by id; unknown id is a no-op returning the same reference', () => {
    const base = doc(imageLayer('a'), imageLayer('b'))
    expect(reduce(base, { type: 'layer/remove', id: 'a' }).layers.map((l) => l.id)).toEqual(['b'])
    expect(reduce(base, { type: 'layer/remove', id: 'zzz' })).toBe(base)
  })

  it('layer/reorder moves a layer, clamps target, no-ops on same index / unknown id', () => {
    const base = doc(imageLayer('a'), imageLayer('b'), imageLayer('c'))
    expect(reduce(base, { type: 'layer/reorder', id: 'a', to: 2 }).layers.map((l) => l.id)).toEqual(
      ['b', 'c', 'a'],
    )
    expect(reduce(base, { type: 'layer/reorder', id: 'c', to: -5 }).layers.map((l) => l.id)).toEqual(
      ['c', 'a', 'b'],
    )
    expect(reduce(base, { type: 'layer/reorder', id: 'a', to: 0 })).toBe(base)
    expect(reduce(base, { type: 'layer/reorder', id: 'zzz', to: 1 })).toBe(base)
  })

  it('layer/transform merges the patch', () => {
    const base = doc(imageLayer('a'))
    const next = reduce(base, { type: 'layer/transform', id: 'a', patch: { x: 0.25, rotation: 1 } })
    expect(next.layers[0]!.transform).toEqual({ x: 0.25, y: 0.5, scale: 1, rotation: 1 })
    expect(reduce(base, { type: 'layer/transform', id: 'zzz', patch: { x: 0 } })).toBe(base)
  })

  it('layer/patch merges layer props but can never change id/type/data', () => {
    const base = doc(imageLayer('a'))
    const next = reduce(base, {
      type: 'layer/patch',
      id: 'a',
      patch: { opacity: 0.5, hidden: true, id: 'hacked', type: 'text', data: {} } as any,
    })
    const layer = next.layers[0]!
    expect(layer.opacity).toBe(0.5)
    expect(layer.hidden).toBe(true)
    expect(layer.id).toBe('a')
    expect(layer.type).toBe('image')
    expect(layer.data).toBe(base.layers[0]!.data)
  })

  it('layer/patchData deep-merges plain objects and replaces primitives/arrays', () => {
    const base = doc(
      imageLayer('a', { color: { adjustments: { brightness: 0.5, contrast: 0.2 } } }),
    )
    const next = reduce(base, {
      type: 'layer/patchData',
      id: 'a',
      patch: { color: { lut: { id: 'fjord', intensity: 1 }, adjustments: { contrast: -0.1 } } },
    })
    const data = next.layers[0]!.data as ImageLayerData
    expect(data.color.lut).toEqual({ id: 'fjord', intensity: 1 })
    // sibling keys survive a nested patch
    expect(data.color.adjustments).toEqual({ brightness: 0.5, contrast: -0.1 })
    expect(data.source).toBe('test://image')
  })

  it('layer/patchData deletes keys set to undefined', () => {
    const base = doc(imageLayer('a', { crop: { x: 0, y: 0, width: 1, height: 1 } }))
    const next = reduce(base, { type: 'layer/patchData', id: 'a', patch: { crop: undefined } })
    expect('crop' in (next.layers[0]!.data as object)).toBe(false)
  })

  it('layer/duplicate inserts a deep copy with a fresh id directly above', () => {
    const base = doc(imageLayer('a'), imageLayer('b'))
    const next = reduce(base, { type: 'layer/duplicate', id: 'a' })
    expect(next.layers).toHaveLength(3)
    const copy = next.layers[1]!
    expect(copy.id).not.toBe('a')
    expect(copy.type).toBe('image')
    expect(copy.data).toEqual(base.layers[0]!.data)
    expect(copy.data).not.toBe(base.layers[0]!.data) // deep copy, not shared
    expect(reduce(base, { type: 'layer/duplicate', id: 'zzz' })).toBe(base)
  })

  it('doc/patch patches size/background and merges meta', () => {
    const base = { ...doc(), meta: { a: 1 } }
    const next = reduce(base, {
      type: 'doc/patch',
      patch: { size: { width: 100, height: 100 }, meta: { b: 2 } },
    })
    expect(next.size).toEqual({ width: 100, height: 100 })
    expect(next.meta).toEqual({ a: 1, b: 2 })
  })

  it('history/* commands are no-ops in the pure reducer', () => {
    const base = doc(imageLayer('a'))
    for (const cmd of [
      { type: 'history/undo' },
      { type: 'history/redo' },
      { type: 'history/beginBatch' },
      { type: 'history/endBatch' },
    ] as Command[]) {
      expect(reduce(base, cmd)).toBe(base)
    }
  })

  it('never mutates the input document (deep-frozen input)', () => {
    const layers: Layer[] = [imageLayer('a'), imageLayer('b')]
    const base = deepFreeze(doc(...layers))
    const commands: Command[] = [
      { type: 'layer/add', layer: imageLayer('c') },
      { type: 'layer/remove', id: 'a' },
      { type: 'layer/reorder', id: 'a', to: 1 },
      { type: 'layer/transform', id: 'a', patch: { x: 0 } },
      { type: 'layer/patch', id: 'a', patch: { opacity: 0.1 } },
      { type: 'layer/patchData', id: 'a', patch: { color: { adjustments: { fade: 1 } } } },
      { type: 'layer/duplicate', id: 'b' },
      { type: 'doc/patch', patch: { background: { kind: 'transparent' } } },
    ]
    for (const cmd of commands) expect(() => reduce(base, cmd)).not.toThrow()
  })
})
