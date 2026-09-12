import {
  composeLayerGesture,
  createDocument,
  createEditorStore,
  DEFAULT_DELETE_TARGET,
  deleteTargetFromProfile,
  hitTestDocument,
  IDLE_GESTURE_INPUT,
  isOverDeleteTarget,
  isDirectManipulationLayer,
  layerGestureConfigFromProfile,
  STORY_PROFILE,
  type EditorStore,
  type Layer,
  type Transform,
} from '@pictor-sdk/core'
import { describe, expect, it } from 'vitest'

/**
 * Orchestration tests for the Story interaction layer.
 *
 * The gesture *geometry* is covered by pure tests in @pictor-sdk/core; these
 * exercise what the surface does with the results — how many history entries a
 * gesture produces, what a drop on the delete target does, whether a tool
 * session can be cancelled, and that locked layers stay out of it.
 *
 * They drive the store the way `LayerGestureSurface` does rather than
 * rendering it, so they run in plain Node with no Gesture Handler or
 * Reanimated runtime.
 */
const ASPECT = 1920 / 1080
const CONFIG = layerGestureConfigFromProfile(STORY_PROFILE.interaction?.layers)

function sticker(id: string, over: Partial<Transform> = {}): Layer {
  return {
    id,
    type: 'sticker',
    transform: { x: 0.5, y: 0.5, scale: 1, rotation: 0, ...over },
    opacity: 1,
    blendMode: 'normal',
    data: { source: `s://${id}`, intrinsic: { width: 200, height: 200 } },
  }
}

function setup(layers: Layer[]) {
  return createEditorStore({
    profile: STORY_PROFILE,
    initialDocument: createDocument({ size: { width: 1080, height: 1920 }, layers }),
  })
}

function transformOf(store: EditorStore, id: string): Transform {
  const layer = store.getState().document.layers.find((l) => l.id === id)
  if (!layer) throw new Error(`no layer ${id}`)
  return layer.transform
}

function undoDepth(store: EditorStore): number {
  let depth = 0
  while (store.getState().canUndo) {
    store.dispatch({ type: 'history/undo' })
    depth++
    if (depth > 50) throw new Error('runaway history')
  }
  return depth
}

/**
 * What the surface does at the end of a gesture: settle the transform, then
 * either delete or write it — exactly one document mutation either way.
 */
function endGesture(
  store: EditorStore,
  id: string,
  base: Transform,
  input = IDLE_GESTURE_INPUT,
  deleteTarget = deleteTargetFromProfile(STORY_PROFILE.interaction?.layers),
) {
  const { transform } = composeLayerGesture(base, input, ASPECT, CONFIG, undefined, true)
  const over = deleteTarget
    ? isOverDeleteTarget({ x: transform.x, y: transform.y }, deleteTarget, ASPECT)
    : false
  if (over) {
    store.dispatch({ type: 'layer/remove', id })
    return { deleted: true, transform }
  }
  const unchanged =
    Math.abs(transform.x - base.x) < 1e-6 &&
    Math.abs(transform.y - base.y) < 1e-6 &&
    Math.abs(transform.scale - base.scale) < 1e-6 &&
    Math.abs(transform.rotation - base.rotation) < 1e-6
  if (!unchanged) store.dispatch({ type: 'layer/transform', id, patch: transform })
  return { deleted: false, transform, committed: !unchanged }
}

describe('history: one entry per gesture', () => {
  it('a drag of any length produces exactly one undo entry', () => {
    const store = setup([sticker('a', { x: 0.2, y: 0.2 })])
    const base = transformOf(store, 'a')
    // many intermediate frames, as a real drag produces
    for (let i = 1; i <= 40; i++) {
      composeLayerGesture(
        base,
        { ...IDLE_GESTURE_INPUT, pan: { x: i * 0.005, y: i * 0.004 } },
        ASPECT,
        CONFIG,
      )
    }
    endGesture(store, 'a', base, {
      ...IDLE_GESTURE_INPUT,
      pan: { x: 0.2, y: 0.16 },
    })
    expect(undoDepth(store)).toBe(1)
  })

  it('a gesture that does not move the layer writes nothing', () => {
    const store = setup([sticker('a', { x: 0.2, y: 0.2 })])
    const base = transformOf(store, 'a')
    const result = endGesture(store, 'a', base)
    expect(result.committed).toBe(false)
    expect(store.getState().canUndo).toBe(false)
  })

  it('undo restores the transform the gesture started from', () => {
    const store = setup([sticker('a', { x: 0.2, y: 0.2 })])
    const base = { ...transformOf(store, 'a') }
    endGesture(store, 'a', base, { ...IDLE_GESTURE_INPUT, pan: { x: 0.3, y: 0.1 } })
    expect(transformOf(store, 'a').x).toBeCloseTo(0.5, 10)
    store.dispatch({ type: 'history/undo' })
    expect(transformOf(store, 'a')).toEqual(base)
  })

  it('two gestures produce two entries', () => {
    const store = setup([sticker('a', { x: 0.2, y: 0.2 })])
    endGesture(store, 'a', transformOf(store, 'a'), {
      ...IDLE_GESTURE_INPUT,
      pan: { x: 0.1, y: 0 },
    })
    endGesture(store, 'a', transformOf(store, 'a'), {
      ...IDLE_GESTURE_INPUT,
      pan: { x: 0, y: 0.1 },
    })
    expect(undoDepth(store)).toBe(2)
  })
})

describe('drag to delete', () => {
  it('dropping on the target removes the layer, as one undo entry', () => {
    const store = setup([sticker('a'), sticker('b')])
    const base = transformOf(store, 'b')
    // pan the layer anchor onto the target
    const pan = {
      x: DEFAULT_DELETE_TARGET.x - base.x,
      y: DEFAULT_DELETE_TARGET.y - base.y,
    }
    const result = endGesture(store, 'b', base, { ...IDLE_GESTURE_INPUT, pan })
    expect(result.deleted).toBe(true)
    expect(store.getState().document.layers.map((l) => l.id)).toEqual(['a'])
    expect(undoDepth(store)).toBe(1)
  })

  it('releasing away from the target keeps the layer', () => {
    const store = setup([sticker('a')])
    const base = transformOf(store, 'a')
    const result = endGesture(store, 'a', base, {
      ...IDLE_GESTURE_INPUT,
      pan: { x: 0, y: 0.1 },
    })
    expect(result.deleted).toBe(false)
    expect(store.getState().document.layers).toHaveLength(1)
  })

  it('a layer that passes over the target but leaves survives', () => {
    const target = DEFAULT_DELETE_TARGET
    const base = { x: 0.5, y: 0.5, scale: 1, rotation: 0 }
    const overMidway = composeLayerGesture(
      base,
      { ...IDLE_GESTURE_INPUT, pan: { x: 0, y: target.y - 0.5 } },
      ASPECT,
      CONFIG,
    )
    expect(isOverDeleteTarget(overMidway.transform, target, ASPECT)).toBe(true)
    // …then the finger moves back up before release
    const store = setup([sticker('a')])
    const result = endGesture(store, 'a', base, {
      ...IDLE_GESTURE_INPUT,
      pan: { x: 0, y: 0.05 },
    })
    expect(result.deleted).toBe(false)
    expect(store.getState().document.layers).toHaveLength(1)
  })

  it('undo brings a deleted layer back', () => {
    const store = setup([sticker('a'), sticker('b')])
    store.dispatch({ type: 'layer/remove', id: 'b' })
    expect(store.getState().document.layers).toHaveLength(1)
    store.dispatch({ type: 'history/undo' })
    expect(store.getState().document.layers.map((l) => l.id)).toEqual(['a', 'b'])
  })

  it('a profile can turn the target off', () => {
    expect(deleteTargetFromProfile({ deleteTarget: false })).toBeNull()
  })
})

describe('tool session cancel', () => {
  it('cancel restores a transform edited inside the session', () => {
    const store = setup([sticker('a')])
    const before = { ...transformOf(store, 'a') }
    store.dispatch({ type: 'history/beginBatch', label: 'tool' })
    store.dispatch({ type: 'layer/transform', id: 'a', patch: { x: 0.9, scale: 3 } })
    store.dispatch({ type: 'history/cancelBatch' })
    expect(transformOf(store, 'a')).toEqual(before)
  })

  it('cancel removes a layer added inside the session', () => {
    const store = setup([sticker('a')])
    store.dispatch({ type: 'history/beginBatch', label: 'tool' })
    store.dispatch({ type: 'layer/add', layer: sticker('new') })
    expect(store.getState().document.layers).toHaveLength(2)
    store.dispatch({ type: 'history/cancelBatch' })
    expect(store.getState().document.layers.map((l) => l.id)).toEqual(['a'])
  })

  it('cancel restores a layer deleted inside the session', () => {
    const store = setup([sticker('a'), sticker('b')])
    store.dispatch({ type: 'history/beginBatch', label: 'tool' })
    store.dispatch({ type: 'layer/remove', id: 'b' })
    store.dispatch({ type: 'history/cancelBatch' })
    expect(store.getState().document.layers.map((l) => l.id)).toEqual(['a', 'b'])
  })

  it('a cancelled session leaves no undo entry behind', () => {
    const store = setup([sticker('a')])
    store.dispatch({ type: 'history/beginBatch', label: 'tool' })
    store.dispatch({ type: 'layer/transform', id: 'a', patch: { x: 0.9 } })
    store.dispatch({ type: 'history/cancelBatch' })
    expect(store.getState().canUndo).toBe(false)
  })

  it('done keeps the edits as a single entry', () => {
    const store = setup([sticker('a')])
    store.dispatch({ type: 'history/beginBatch', label: 'tool' })
    store.dispatch({ type: 'layer/transform', id: 'a', patch: { x: 0.7 } })
    store.dispatch({ type: 'layer/transform', id: 'a', patch: { x: 0.9 } })
    store.dispatch({ type: 'history/endBatch' })
    expect(transformOf(store, 'a').x).toBeCloseTo(0.9, 10)
    expect(undoDepth(store)).toBe(1)
  })
})

describe('locked layers', () => {
  it('are never returned by the hit test, so they cannot be grabbed', () => {
    const store = setup([sticker('a')])
    store.dispatch({ type: 'layer/patch', id: 'a', patch: { locked: true } })
    const hit = hitTestDocument(
      store.getState().document,
      { x: 0.5, y: 0.5 },
      store.registry,
    )
    expect(hit).toBeUndefined()
  })

  it('an unlocked layer underneath is grabbed instead', () => {
    const store = setup([sticker('under'), sticker('over')])
    store.dispatch({ type: 'layer/patch', id: 'over', patch: { locked: true } })
    const hit = hitTestDocument(
      store.getState().document,
      { x: 0.5, y: 0.5 },
      store.registry,
    )
    expect(hit?.id).toBe('under')
  })

  it('top-most unlocked layer wins when layers overlap', () => {
    const store = setup([sticker('under'), sticker('over')])
    const hit = hitTestDocument(
      store.getState().document,
      { x: 0.5, y: 0.5 },
      store.registry,
    )
    expect(hit?.id).toBe('over')
  })
})

describe('Story overlay eligibility', () => {
  it('hit testing skips the base media and reaches an eligible overlay', () => {
    const base = sticker('base')
    base.type = 'image'
    const overlay = sticker('overlay')
    const store = setup([base, overlay])
    const layers = STORY_PROFILE.interaction?.layers
    const hit = hitTestDocument(
      store.getState().document,
      { x: 0.5, y: 0.5 },
      store.registry,
      (layer, index) => isDirectManipulationLayer(layer, index, layers),
    )
    expect(hit?.id).toBe('overlay')
  })

  it('does not return the base media when no overlay is hit', () => {
    const base = sticker('base')
    base.type = 'image'
    const store = setup([base])
    const layers = STORY_PROFILE.interaction?.layers
    expect(
      hitTestDocument(
        store.getState().document,
        { x: 0.5, y: 0.5 },
        store.registry,
        (layer, index) => isDirectManipulationLayer(layer, index, layers),
      ),
    ).toBeUndefined()
  })
})
