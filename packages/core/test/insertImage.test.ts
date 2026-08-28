import { describe, expect, it } from 'vitest'
import {
  createEditorStore,
  createImageLayer,
  createImageLayers,
  deserialize,
  insertImageCommands,
  sanitizeIntrinsic,
  serialize,
  STORY_PROFILE,
  DEFAULT_INSERT_IMAGE,
  type ImageLayerData,
  type InsertableImage,
} from '../src'
import { doc, imageLayer } from './helpers'

const photo = (n: number, size = { width: 1200, height: 1600 }): InsertableImage => ({
  source: `file:///photo-${n}.jpg`,
  intrinsic: size,
})

const base = () => doc(imageLayer('base'))
const imageLayersOf = (d: ReturnType<typeof base>) => d.layers.filter((l) => l.type === 'image')

describe('createImageLayer', () => {
  it('is an ordinary image layer — no new type', () => {
    // The whole point: the existing renderer, hit-testing and gesture surfaces
    // already handle it, so inventing a type would be work for nothing.
    const layer = createImageLayer(photo(1))
    expect(layer.type).toBe('image')
    expect(layer.opacity).toBe(1)
    expect(layer.blendMode).toBe('normal')
    expect((layer.data as ImageLayerData).color).toEqual({ adjustments: {} })
  })

  it('starts centred at the configured fraction of the canvas width', () => {
    const layer = createImageLayer(photo(1))
    expect(layer.transform).toMatchObject({ x: 0.5, y: 0.5, rotation: 0 })
    expect(layer.transform.scale).toBe(DEFAULT_INSERT_IMAGE.width)
  })

  it('preserves the source aspect without computing it', () => {
    // A layer's natural width is one document-width unit and its height comes
    // from the intrinsic size, so setting the *width* fraction is enough — a
    // portrait and a landscape photo inserted together read as the same size
    // rather than one dwarfing the other.
    const portrait = createImageLayer(photo(1, { width: 1000, height: 2000 }))
    const landscape = createImageLayer(photo(2, { width: 2000, height: 1000 }))
    expect(portrait.transform.scale).toBe(landscape.transform.scale)
    expect((portrait.data as ImageLayerData).intrinsic).toEqual({ width: 1000, height: 2000 })
    expect((landscape.data as ImageLayerData).intrinsic).toEqual({ width: 2000, height: 1000 })
  })

  it('accepts a full transform override for a host with its own presentation', () => {
    const layer = createImageLayer(photo(1), {
      transform: { x: 0.1, y: 0.9, scale: 0.25, rotation: 0.4 },
    })
    expect(layer.transform).toMatchObject({ x: 0.1, y: 0.9, scale: 0.25, rotation: 0.4 })
  })

  it('lets a host override just the width', () => {
    expect(createImageLayer(photo(1), { width: 0.3 }).transform.scale).toBe(0.3)
  })

  it('clamps an absurd width rather than producing an unusable layer', () => {
    expect(createImageLayer(photo(1), { width: 0 }).transform.scale).toBeGreaterThan(0)
    expect(createImageLayer(photo(1), { width: 1e6 }).transform.scale).toBeLessThanOrEqual(4)
    expect(createImageLayer(photo(1), { width: Number.NaN }).transform.scale).toBeGreaterThan(0)
  })

  it('gives every layer a distinct id', () => {
    const ids = new Set([1, 2, 3, 4, 5].map((n) => createImageLayer(photo(n)).id))
    expect(ids.size).toBe(5)
  })
})

describe('sanitizeIntrinsic — decoded metadata is not trustworthy', () => {
  it('passes a sane size through', () => {
    expect(sanitizeIntrinsic({ width: 800, height: 600 })).toEqual({ width: 800, height: 600 })
  })

  it('falls back to a square for anything unusable', () => {
    for (const bad of [
      undefined,
      { width: 0, height: 100 },
      { width: 100, height: 0 },
      { width: -5, height: 5 },
      { width: Number.NaN, height: 10 },
      { width: 10, height: Number.POSITIVE_INFINITY },
    ]) {
      expect(sanitizeIntrinsic(bad as never)).toEqual({ width: 1, height: 1 })
    }
  })

  it('bounds a ratio that would place an unusable layer', () => {
    expect(sanitizeIntrinsic({ width: 100000, height: 1 })).toEqual({ width: 100, height: 1 })
    expect(sanitizeIntrinsic({ width: 1, height: 100000 })).toEqual({ width: 1, height: 100 })
  })
})

describe('createImageLayers — a whole picker result', () => {
  it('cascades so no photo hides another exactly', () => {
    const layers = createImageLayers([photo(1), photo(2), photo(3)])
    const positions = layers.map((l) => `${l.transform.x},${l.transform.y}`)
    expect(new Set(positions).size).toBe(3)
    expect(layers[0]!.transform).toMatchObject({ x: 0.5, y: 0.5 })
  })

  it('wraps rather than marching off the canvas', () => {
    // A large multi-select must not pile the last photos into a corner.
    const layers = createImageLayers(Array.from({ length: 30 }, (_, i) => photo(i)))
    for (const layer of layers) {
      expect(layer.transform.x).toBeLessThan(1)
      expect(layer.transform.y).toBeLessThan(1)
      expect(layer.transform.x).toBeGreaterThan(0)
    }
  })

  it('does not cascade when the host turns it off', () => {
    const layers = createImageLayers([photo(1), photo(2)], { cascade: 0 })
    expect(layers[0]!.transform).toMatchObject({ x: 0.5, y: 0.5 })
    expect(layers[1]!.transform).toMatchObject({ x: 0.5, y: 0.5 })
  })

  it('returns an empty list for an empty result', () => {
    expect(createImageLayers([])).toEqual([])
  })
})

describe('transaction semantics', () => {
  it('adding several is one batch by default', () => {
    // A picker result is one user action, so undo should take back what the
    // user did rather than one photo at a time.
    const commands = insertImageCommands(createImageLayers([photo(1), photo(2), photo(3)]))
    expect(commands[0]).toMatchObject({ type: 'history/beginBatch' })
    expect(commands[commands.length - 1]).toMatchObject({ type: 'history/endBatch' })
    expect(commands.filter((c) => c.type === 'layer/add')).toHaveLength(3)
  })

  it('is configurable to one entry per photo', () => {
    const commands = insertImageCommands(createImageLayers([photo(1), photo(2)]), { batch: false })
    expect(commands.every((c) => c.type === 'layer/add')).toBe(true)
    expect(commands).toHaveLength(2)
  })

  it('emits no batch for an empty insertion', () => {
    expect(insertImageCommands([])).toEqual([])
  })
})

describe('applied to a document', () => {
  const apply = (commands: ReturnType<typeof insertImageCommands>) => {
    const store = createEditorStore({ profile: STORY_PROFILE, initialDocument: base() })
    for (const command of commands) store.dispatch(command)
    return store
  }

  it('adds every photo above the base, in order', () => {
    const layers = createImageLayers([photo(1), photo(2), photo(3)])
    const store = apply(insertImageCommands(layers))
    const document = store.getState().document
    expect(document.layers).toHaveLength(4)
    expect(document.layers[0]!.id).toBe('base')
    expect(document.layers.slice(1).map((l) => l.id)).toEqual(layers.map((l) => l.id))
  })

  it('adding several is one undo entry', () => {
    const store = apply(insertImageCommands(createImageLayers([photo(1), photo(2), photo(3)])))
    expect(store.getState().document.layers).toHaveLength(4)
    store.dispatch({ type: 'history/undo' })
    expect(store.getState().document.layers).toHaveLength(1)
  })

  it('adding one at a time is one entry each', () => {
    const store = apply(
      insertImageCommands(createImageLayers([photo(1), photo(2)]), { batch: false }),
    )
    expect(store.getState().document.layers).toHaveLength(3)
    store.dispatch({ type: 'history/undo' })
    expect(store.getState().document.layers).toHaveLength(2)
    store.dispatch({ type: 'history/undo' })
    expect(store.getState().document.layers).toHaveLength(1)
  })

  it('redo restores the whole insertion', () => {
    const store = apply(insertImageCommands(createImageLayers([photo(1), photo(2)])))
    store.dispatch({ type: 'history/undo' })
    store.dispatch({ type: 'history/redo' })
    expect(store.getState().document.layers).toHaveLength(3)
  })

  it('cancel adds nothing at all', () => {
    // Not "adds and then removes" — the document must never have held them, so
    // no undo entry is left behind either.
    const store = createEditorStore({ profile: STORY_PROFILE, initialDocument: base() })
    const layers = createImageLayers([photo(1), photo(2)])
    store.dispatch({ type: 'history/beginBatch', label: 'add-photos' })
    for (const layer of layers) store.dispatch({ type: 'layer/add', layer })
    store.dispatch({ type: 'history/cancelBatch' })
    expect(store.getState().document.layers).toHaveLength(1)
    expect(store.getState().canUndo).toBe(false)
  })

  it('gives each photo independent state', () => {
    const store = apply(insertImageCommands(createImageLayers([photo(1), photo(2), photo(3)])))
    const [, a, b, c] = store.getState().document.layers
    store.dispatch({ type: 'layer/transform', id: a!.id, patch: { x: 0.2, rotation: 0.5 } })
    store.dispatch({
      type: 'layer/patchData',
      id: b!.id,
      patch: { color: { adjustments: { brightness: 0.4 } } },
    })
    store.dispatch({ type: 'layer/patch', id: c!.id, patch: { opacity: 0.5 } })

    const after = store.getState().document.layers
    expect(after[1]!.transform).toMatchObject({ x: 0.2, rotation: 0.5 })
    // Compared against its own starting value, not 0.5 — the second photo sits
    // at a cascade offset, and the claim is that it was left alone.
    expect(after[2]!.transform.x).toBe(b!.transform.x)
    expect(after[2]!.transform.rotation).toBe(0)
    expect((after[2]!.data as ImageLayerData).color.adjustments).toEqual({ brightness: 0.4 })
    expect((after[1]!.data as ImageLayerData).color.adjustments).toEqual({})
    expect(after[3]!.opacity).toBe(0.5)
    expect(after[1]!.opacity).toBe(1)
  })

  it('round-trips a document holding several photos', () => {
    const store = apply(insertImageCommands(createImageLayers([photo(1), photo(2), photo(3)])))
    const document = store.getState().document
    const restored = deserialize(serialize(document))
    expect(restored).toEqual(document)
    expect(imageLayersOf(restored)).toHaveLength(4)
  })
})
