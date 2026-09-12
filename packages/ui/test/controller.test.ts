import {
  createEditorStore,
  createDocument,
  createHistory,
  IDENTITY,
  POST_PROFILE,
  type Layer,
} from '@pictor-sdk/core'
import { describe, expect, it, vi } from 'vitest'
import { createGestureController } from '../src/gestures/controller'

function imageLayer(id: string): Layer {
  return {
    id,
    type: 'image',
    transform: { ...IDENTITY },
    opacity: 1,
    blendMode: 'normal',
    data: {
      source: 'test://img',
      intrinsic: { width: 1000, height: 800 },
      color: { adjustments: {} },
    },
  }
}

const METRICS = { width: 540, height: 675 } // half-scale preview of 1080×1350

function setup(layers: Layer[] = [imageLayer('a')]) {
  const store = createEditorStore({
    profile: POST_PROFILE,
    initialDocument: createDocument({ size: { width: 1080, height: 1350 }, layers }),
  })
  const onSnap = vi.fn()
  const controller = createGestureController(store, () => METRICS, { onSnap })
  return { store, controller, onSnap }
}

describe('gesture controller', () => {
  it('a full drag produces exactly one history entry', () => {
    const { store, controller } = setup()
    store.select(['a'])
    controller.begin()
    for (let i = 1; i <= 60; i++) controller.setPan(i, i / 2)
    controller.end()

    const t = store.getState().document.layers[0]!.transform
    expect(t.x).toBeCloseTo(0.5 + 60 / 540)
    expect(t.y).toBeCloseTo(0.5 + 30 / 675)

    store.dispatch({ type: 'history/undo' })
    expect(store.getState().document.layers[0]!.transform.x).toBe(0.5)
    expect(store.getState().canUndo).toBe(false) // exactly one entry
  })

  it('simultaneous recognizers share one batch (refcounted begin/end)', () => {
    const { store, controller } = setup()
    store.select(['a'])
    controller.begin() // pan
    controller.begin() // pinch
    controller.setPan(100, 0)
    controller.setPinch(2)
    controller.end()
    controller.setPan(120, 0) // pan continues after pinch lifted
    controller.end()

    const t = store.getState().document.layers[0]!.transform
    expect(t.scale).toBeCloseTo(2)
    expect(t.x).toBeCloseTo(0.5 + 120 / 540)

    store.dispatch({ type: 'history/undo' })
    expect(store.getState().document.layers[0]!.transform).toEqual(IDENTITY)
    expect(store.getState().canUndo).toBe(false)
  })

  it('rotation snaps within 4° and fires onSnap exactly once per engagement', () => {
    const { store, controller, onSnap } = setup()
    store.select(['a'])
    controller.begin()
    controller.setRotate(0.5) // no snap
    expect(store.getState().document.layers[0]!.transform.rotation).toBeCloseTo(0.5)
    controller.setRotate(Math.PI / 2 - 0.03) // within 4° of 90°
    expect(store.getState().document.layers[0]!.transform.rotation).toBeCloseTo(Math.PI / 2)
    controller.setRotate(Math.PI / 2 - 0.02) // still snapped — no second event
    controller.end()
    expect(onSnap.mock.calls.filter(([e]) => e.kind === 'rotation')).toHaveLength(1)
  })

  it('centre snap pulls x/y to 0.5', () => {
    const { store, controller, onSnap } = setup()
    store.select(['a'])
    controller.begin()
    controller.setPan(5, 0) // 5/540 ≈ 0.009 < 0.02 → snap back to centre
    controller.end()
    expect(store.getState().document.layers[0]!.transform.x).toBe(0.5)
    expect(onSnap).toHaveBeenCalledWith({ kind: 'centerX' })
  })

  it('does nothing without a selection, and ignores locked layers', () => {
    const { store, controller } = setup()
    controller.begin()
    controller.setPan(100, 100)
    controller.end()
    expect(store.getState().document.layers[0]!.transform).toEqual(IDENTITY)
    expect(store.getState().canUndo).toBe(false)

    store.dispatch({ type: 'layer/patch', id: 'a', patch: { locked: true } })
    store.select(['a'])
    controller.begin()
    controller.setPan(100, 100)
    controller.end()
    expect(store.getState().document.layers[0]!.transform).toEqual(IDENTITY)
  })

  it('tap hit-tests and selects; tap on empty space clears', () => {
    const { store, controller } = setup()
    // image spans full width, height 864/1350 of doc centred: tap centre hits
    controller.tap(270, 337.5)
    expect(store.getState().selection).toEqual(['a'])
    // top-left corner is outside the image box
    controller.tap(1, 1)
    expect(store.getState().selection).toEqual([])
  })

  it('pinch scale clamps above zero', () => {
    const { store, controller } = setup()
    store.select(['a'])
    controller.begin()
    controller.setPinch(0.000001)
    controller.end()
    expect(store.getState().document.layers[0]!.transform.scale).toBeGreaterThan(0)
  })
})

describe('history batching invariant (createHistory directly)', () => {
  it('interleaved batches never leak intermediate states', () => {
    const h = createHistory(createDocument({ size: { width: 100, height: 100 }, layers: [imageLayer('a')] }))
    h.apply({ type: 'history/beginBatch' })
    for (let i = 0; i < 100; i++) h.apply({ type: 'layer/transform', id: 'a', patch: { rotation: i / 100 } })
    h.apply({ type: 'history/endBatch' })
    h.apply({ type: 'history/undo' })
    expect(h.present.layers[0]!.transform.rotation).toBe(0)
    expect(h.canUndo).toBe(false)
  })
})
