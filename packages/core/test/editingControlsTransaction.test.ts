import { describe, expect, it } from 'vitest'
import { createDocument } from '../src/document'
import { adjustmentResetPatch, flipPatch } from '../src/editingControls'
import { docPointToLayerLocal, layerNaturalSize } from '../src/geometry'
import { createEditorStore } from '../src/store'
import {
  POST_PROFILE,
  type ImageLayerData,
  type Layer,
  type Transform,
} from '../src/types'

const IMAGE: Layer = {
  id: 'img',
  type: 'image',
  transform: { x: 0.5, y: 0.5, scale: 1, rotation: 0 },
  opacity: 1,
  blendMode: 'normal',
  data: {
    source: {},
    intrinsic: { width: 1000, height: 1000 },
    color: { adjustments: { contrast: 0.5, vignette: 0.4 } },
  } satisfies ImageLayerData,
}

function editor() {
  const store = createEditorStore({
    profile: POST_PROFILE,
    initialDocument: createDocument({ size: { width: 1080, height: 1080 }, layers: [IMAGE] }),
  })
  const d = store.dispatch
  const doc = () => store.getState().document
  const image = () => doc().layers.find((l) => l.id === 'img')!
  const adjustments = () => (image().data as ImageLayerData).color.adjustments
  return { store, d, doc, image, adjustments }
}

describe('reset stays inside the tool session', () => {
  it('clears only the named adjustment', () => {
    const e = editor()
    e.d({ type: 'history/beginBatch', label: 'adjust' })
    e.d({ type: 'layer/patchData', id: 'img', patch: adjustmentResetPatch('contrast') })
    e.d({ type: 'history/endBatch' })
    expect(e.adjustments().contrast).toBeUndefined()
    expect(e.adjustments().vignette).toBe(0.4)
  })

  it('is not its own undo entry', () => {
    const e = editor()
    e.d({ type: 'history/beginBatch', label: 'adjust' })
    // a whole session: change one, reset another, change a third
    e.d({ type: 'layer/patchData', id: 'img', patch: { color: { adjustments: { warmth: 0.3 } } } })
    e.d({ type: 'layer/patchData', id: 'img', patch: adjustmentResetPatch('contrast') })
    e.d({ type: 'layer/patchData', id: 'img', patch: { color: { adjustments: { fade: 0.2 } } } })
    e.d({ type: 'history/endBatch' })

    // one undo returns the whole session, reset included
    e.d({ type: 'history/undo' })
    expect(e.adjustments().contrast).toBe(0.5)
    expect(e.adjustments().warmth).toBeUndefined()
    expect(e.adjustments().fade).toBeUndefined()
    expect(e.store.getState().canUndo).toBe(false)
  })

  it('is rolled back by Cancel like any other edit', () => {
    const e = editor()
    e.d({ type: 'history/beginBatch', label: 'adjust' })
    e.d({ type: 'layer/patchData', id: 'img', patch: adjustmentResetPatch('contrast') })
    e.d({ type: 'history/cancelBatch' })
    expect(e.adjustments().contrast).toBe(0.5)
  })

  it('leaves nothing in the serialized document', () => {
    const e = editor()
    e.d({ type: 'history/beginBatch', label: 'adjust' })
    e.d({ type: 'layer/patchData', id: 'img', patch: adjustmentResetPatch('contrast') })
    e.d({ type: 'history/endBatch' })
    // not `contrast: 0` — the key is gone
    expect(Object.keys(e.adjustments())).not.toContain('contrast')
  })

  it('resetting an untouched adjustment changes nothing and records nothing', () => {
    const e = editor()
    e.d({ type: 'history/beginBatch', label: 'adjust' })
    e.d({ type: 'layer/patchData', id: 'img', patch: adjustmentResetPatch('grain') })
    e.d({ type: 'history/endBatch' })
    expect(e.adjustments()).toEqual({ contrast: 0.5, vignette: 0.4 })
  })
})

describe('flip works on transformed and cropped media', () => {
  function flip(e: ReturnType<typeof editor>, axis: 'horizontal' | 'vertical') {
    e.d({ type: 'history/beginBatch', label: 'crop' })
    e.d({ type: 'layer/transform', id: 'img', patch: flipPatch(e.image().transform, axis) })
    e.d({ type: 'history/endBatch' })
  }

  it('preserves position, scale and rotation', () => {
    const e = editor()
    e.d({ type: 'layer/transform', id: 'img', patch: { x: 0.3, y: 0.7, scale: 2, rotation: 0.5 } })
    const before = { ...e.image().transform }
    flip(e, 'horizontal')
    const after = e.image().transform
    expect(after.x).toBe(before.x)
    expect(after.y).toBe(before.y)
    expect(after.scale).toBe(before.scale)
    expect(after.rotation).toBe(before.rotation)
    expect(after.flipX).toBe(true)
  })

  it('leaves the crop window untouched', () => {
    const e = editor()
    const crop = { x: 0.1, y: 0.2, width: 0.5, height: 0.6 }
    e.d({ type: 'layer/patchData', id: 'img', patch: { crop, straighten: 0.2 } })
    flip(e, 'horizontal')
    const data = e.image().data as ImageLayerData
    expect(data.crop).toEqual(crop)
    expect(data.straighten).toBe(0.2)
  })

  it('is one undo entry and round-trips', () => {
    const e = editor()
    flip(e, 'vertical')
    expect(e.image().transform.flipY).toBe(true)
    e.d({ type: 'history/undo' })
    expect(e.image().transform.flipY ?? false).toBe(false)
    e.d({ type: 'history/redo' })
    expect(e.image().transform.flipY).toBe(true)
  })

  it('hit-testing mirrors with the render', () => {
    // docPointToLayerLocal reads the same two flags the renderer does, so a
    // point on the layer's left maps to the right once flipped
    const e = editor()
    const layer = e.image()
    const natural = layerNaturalSize(layer, e.store.registry, e.doc())
    const point = { x: 0.3, y: 0.5 }
    const upright = docPointToLayerLocal(point, layer, natural, e.doc())

    flip(e, 'horizontal')
    const flipped = docPointToLayerLocal(point, e.image(), natural, e.doc())

    // local x is mirrored about the layer centre; y is unchanged
    expect(flipped.x).toBeCloseTo(1 - upright.x, 10)
    expect(flipped.y).toBeCloseTo(upright.y, 10)
  })

  it('hit-testing mirrors on a rotated, scaled layer too', () => {
    const e = editor()
    const moved: Partial<Transform> = { x: 0.4, y: 0.6, scale: 1.7, rotation: 0.6 }
    e.d({ type: 'layer/transform', id: 'img', patch: moved })
    const natural = layerNaturalSize(e.image(), e.store.registry, e.doc())
    const point = { x: 0.35, y: 0.55 }
    const upright = docPointToLayerLocal(point, e.image(), natural, e.doc())

    flip(e, 'vertical')
    const flipped = docPointToLayerLocal(point, e.image(), natural, e.doc())
    expect(flipped.y).toBeCloseTo(1 - upright.y, 10)
    expect(flipped.x).toBeCloseTo(upright.x, 10)
  })
})
