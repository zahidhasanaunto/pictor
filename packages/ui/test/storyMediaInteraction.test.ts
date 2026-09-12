import {
  composeMediaGesture,
  createDocument,
  createEditorStore,
  initialMediaTransform,
  isBaseImageLayer,
  isSameTransform,
  mediaConfigFromProfile,
  mediaFitScale,
  mediaPanBounds,
  POST_PROFILE,
  STORY_PROFILE,
  type EditorStore,
  type Layer,
  type MediaGestureInput,
  type ResolvedMediaConfig,
  type Size,
  type Transform,
} from '@pictor-sdk/core'
import { describe, expect, it } from 'vitest'
import {
  composeMediaGestureUI,
  mediaFitScaleUI,
  mediaPanBoundsUI,
} from '../src/gestures/mediaGestureWorklet'
import { resolveGestureSurface } from '../src/gestures/routing'

const CANVAS: Size = { width: 1080, height: 1920 }
const CONFIG = mediaConfigFromProfile(STORY_PROFILE.interaction?.media)

function imageLayer(id: string, intrinsic: Size, over: Partial<Transform> = {}): Layer {
  return {
    id,
    type: 'image',
    transform: { x: 0.5, y: 0.5, scale: 1, rotation: 0, ...over },
    opacity: 1,
    blendMode: 'normal',
    data: { source: `s://${id}`, intrinsic, color: { adjustments: {} } },
  }
}

function overlay(id: string, type: 'sticker' | 'text' | 'image'): Layer {
  return {
    id,
    type,
    transform: { x: 0.5, y: 0.5, scale: 1, rotation: 0 },
    opacity: 1,
    blendMode: 'normal',
    data:
      type === 'image'
        ? { source: `s://${id}`, intrinsic: { width: 10, height: 10 }, color: { adjustments: {} } }
        : { source: `s://${id}`, intrinsic: { width: 10, height: 10 } },
  }
}

function setup(layers: Layer[]) {
  return createEditorStore({
    profile: STORY_PROFILE,
    initialDocument: createDocument({ size: CANVAS, layers }),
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

/** What ToolPanelHost does around a tool session. */
function session(store: EditorStore, body: () => void, finish: 'done' | 'cancel' = 'done') {
  store.dispatch({ type: 'history/beginBatch', label: 'media' })
  body()
  store.dispatch({ type: finish === 'done' ? 'history/endBatch' : 'history/cancelBatch' })
}

// ─────────────────────────────────────────────────────────────
// Gesture routing
// ─────────────────────────────────────────────────────────────

describe('gesture routing by active tool', () => {
  it('the media tool owns the surface', () => {
    expect(resolveGestureSurface('media')).toBe('media')
  })

  it('drawing owns the surface, so strokes never become layer drags', () => {
    expect(resolveGestureSurface('draw')).toBe('draw')
  })

  it('crop keeps the Post surface', () => {
    expect(resolveGestureSurface('crop')).toBe('crop')
  })

  it('tilt shift takes the whole canvas rather than overlay hit-testing', () => {
    // Overlay hit-testing would hand the drag to whatever layer sits under the
    // finger, so placing the focus region would move a sticker instead.
    expect(resolveGestureSurface('tilt')).toBe('tilt')
  })

  it('the text composer owns the screen, so no canvas surface is mounted', () => {
    // not mounting is the strongest form of "disabled": no recogniser exists to
    // arbitrate with, so a tap meant for the caret cannot start a canvas
    // gesture and a drag begins immediately once composing ends
    expect(resolveGestureSurface('text')).toBe('text')
  })

  it('every canvas surface is disabled while composing', () => {
    const surface = resolveGestureSurface('text')
    for (const other of ['overlay', 'media', 'draw', 'crop', 'tilt']) expect(surface).not.toBe(other)
  })

  it('everything else falls through to overlay hit-testing', () => {
    for (const tool of ['sticker', 'filter', 'adjust', 'layout', 'layers', 'acme.custom']) {
      expect(resolveGestureSurface(tool)).toBe('overlay')
    }
  })

  it('no active tool is overlay, not media', () => {
    expect(resolveGestureSurface(null)).toBe('overlay')
    expect(resolveGestureSurface(undefined)).toBe('overlay')
  })

  it('exactly one surface is selected for any tool', () => {
    // media, draw, crop and text each own the canvas; null falls to overlay
    const kinds = ['media', 'draw', 'crop', 'text', null].map(resolveGestureSurface)
    expect(new Set(kinds).size).toBe(5)
  })
})

describe('base media versus overlay selection', () => {
  const doc = createDocument({
    size: CANVAS,
    layers: [imageLayer('base', { width: 1080, height: 2400 }), overlay('sticker', 'sticker'), overlay('photo', 'image')],
  })

  it('the bottom-most image is the base media', () => {
    expect(isBaseImageLayer(doc.layers, 'base')).toBe(true)
  })

  it('an overlay image stays an overlay and is not mistaken for the base', () => {
    expect(isBaseImageLayer(doc.layers, 'photo')).toBe(false)
  })

  it('overlay hit-testing excludes the base image in the Story profile', () => {
    expect(STORY_PROFILE.interaction?.layers?.excludeBaseImage).toBe(true)
  })

  it('overlay image layers remain movable in the Story profile', () => {
    expect(STORY_PROFILE.interaction?.layers?.movableTypes).toContain('image')
  })

  it('Post profiles have no media tool, so the base photo is crop-only', () => {
    expect(POST_PROFILE.tools).not.toContain('media')
    expect(POST_PROFILE.interaction?.media).toBeUndefined()
  })
})

// ─────────────────────────────────────────────────────────────
// UI-thread parity
// ─────────────────────────────────────────────────────────────

describe('worklet parity with core', () => {
  const INTRINSICS: Size[] = [
    { width: 1080, height: 2400 },
    { width: 4000, height: 2250 },
    { width: 1000, height: 1000 },
    { width: 12000, height: 9000 },
  ]
  const CONFIGS: ResolvedMediaConfig[] = [
    CONFIG,
    { ...CONFIG, rotationEnabled: false },
    { ...CONFIG, fit: 'cover' },
    { ...CONFIG, fit: 'contain', minScaleFactor: 0.5 },
    { ...CONFIG, resistance: 0 },
    { ...CONFIG, maxScale: 2 },
  ]
  const BASES: Transform[] = [
    { x: 0.5, y: 0.5, scale: 1, rotation: 0 },
    { x: 0.42, y: 0.61, scale: 2.3, rotation: 0.4 },
    { x: 0.5, y: 0.5, scale: 0.6, rotation: -1.1 },
  ]
  const INPUTS: MediaGestureInput[] = [
    { pan: { x: 0, y: 0 }, scale: 1, rotation: 0, focal: { x: 0.5, y: 0.5 } },
    { pan: { x: 0.12, y: -0.08 }, scale: 2.1, rotation: 0.35, focal: { x: 0.7, y: 0.3 } },
    { pan: { x: -0.3, y: 0.9 }, scale: 0.4, rotation: -0.6, focal: { x: 0.2, y: 0.8 } },
    { pan: { x: 0, y: 0 }, scale: 50, rotation: 0, focal: { x: 0.5, y: 0.5 } },
  ]

  it('matches composeMediaGesture across the input grid', () => {
    let checked = 0
    for (const config of CONFIGS) {
      for (const intrinsic of INTRINSICS) {
        for (const base of BASES) {
          for (const gestureInput of INPUTS) {
            for (const settle of [false, true]) {
              const core = composeMediaGesture(
                base,
                gestureInput,
                CANVAS,
                intrinsic,
                config,
                settle,
              )
              const ui = composeMediaGestureUI(
                base,
                {
                  panX: gestureInput.pan.x,
                  panY: gestureInput.pan.y,
                  pinch: gestureInput.scale,
                  rotate: gestureInput.rotation,
                  focalX: gestureInput.focal.x,
                  focalY: gestureInput.focal.y,
                },
                CANVAS,
                intrinsic,
                config,
                settle,
              )
              expect(ui.x).toBeCloseTo(core.x, 12)
              expect(ui.y).toBeCloseTo(core.y, 12)
              expect(ui.scale).toBeCloseTo(core.scale, 12)
              expect(ui.rotation).toBeCloseTo(core.rotation, 12)
              checked++
            }
          }
        }
      }
    }
    expect(checked).toBe(CONFIGS.length * INTRINSICS.length * BASES.length * INPUTS.length * 2)
  })

  it('fit scale agrees with core', () => {
    for (const fit of ['width', 'cover', 'contain'] as const) {
      for (const rotation of [0, 0.5, Math.PI / 2, -1.2]) {
        for (const intrinsic of INTRINSICS) {
          expect(mediaFitScaleUI(intrinsic, CANVAS, fit, rotation)).toBeCloseTo(
            mediaFitScale(intrinsic, CANVAS, fit, rotation),
            12,
          )
        }
      }
    }
  })

  it('pan bounds agree with core', () => {
    for (const scale of [0.5, 1, 2.7]) {
      for (const rotation of [0, 0.3, Math.PI / 2]) {
        for (const intrinsic of INTRINSICS) {
          const ui = mediaPanBoundsUI(intrinsic, CANVAS, scale, rotation)
          const core = mediaPanBounds(intrinsic, CANVAS, scale, rotation)
          expect(ui.minX).toBeCloseTo(core.minX, 12)
          expect(ui.maxX).toBeCloseTo(core.maxX, 12)
          expect(ui.minY).toBeCloseTo(core.minY, 12)
          expect(ui.maxY).toBeCloseTo(core.maxY, 12)
        }
      }
    }
  })
})

// ─────────────────────────────────────────────────────────────
// Session / history orchestration
// ─────────────────────────────────────────────────────────────

describe('media tool session', () => {
  const INTRINSIC: Size = { width: 1080, height: 2400 }

  /** What the surface commits when a gesture settles. */
  function settleGesture(store: EditorStore, id: string, gestureInput: MediaGestureInput) {
    const next = composeMediaGesture(
      transformOf(store, id),
      gestureInput,
      CANVAS,
      INTRINSIC,
      CONFIG,
      true,
    )
    store.dispatch({ type: 'layer/transform', id, patch: next })
  }

  it('a whole session of gestures is exactly one undo entry', () => {
    const store = setup([imageLayer('base', INTRINSIC)])
    session(store, () => {
      settleGesture(store, 'base', {
        pan: { x: 0, y: 0.1 },
        scale: 2,
        rotation: 0,
        focal: { x: 0.5, y: 0.5 },
      })
      settleGesture(store, 'base', {
        pan: { x: 0.05, y: 0 },
        scale: 1,
        rotation: 0,
        focal: { x: 0.5, y: 0.5 },
      })
      settleGesture(store, 'base', {
        pan: { x: 0, y: -0.05 },
        scale: 1,
        rotation: 0,
        focal: { x: 0.5, y: 0.5 },
      })
    })
    expect(undoDepth(store)).toBe(1)
  })

  it('a session that changes nothing records no undo entry', () => {
    const store = setup([imageLayer('base', INTRINSIC)])
    session(store, () => {})
    expect(store.getState().canUndo).toBe(false)
  })

  it('a gesture that settles where it started is not written at all', () => {
    // the surface's guard: no document write, so nothing can reach history
    const store = setup([imageLayer('base', INTRINSIC)])
    const before = transformOf(store, 'base')
    const settled = composeMediaGesture(
      before,
      { pan: { x: 0, y: 0 }, scale: 1, rotation: 0, focal: { x: 0.3, y: 0.7 } },
      CANVAS,
      INTRINSIC,
      CONFIG,
      true,
    )
    expect(isSameTransform(before, settled)).toBe(true)
  })

  it('a real gesture is written, so the guard does not swallow edits', () => {
    const store = setup([imageLayer('base', INTRINSIC)])
    const before = transformOf(store, 'base')
    const settled = composeMediaGesture(
      before,
      { pan: { x: 0, y: 0.1 }, scale: 2, rotation: 0, focal: { x: 0.5, y: 0.5 } },
      CANVAS,
      INTRINSIC,
      CONFIG,
      true,
    )
    expect(isSameTransform(before, settled)).toBe(false)
  })

  it('Cancel restores the pre-session transform exactly', () => {
    const store = setup([imageLayer('base', INTRINSIC)])
    const before = { ...transformOf(store, 'base') }
    session(
      store,
      () => {
        settleGesture(store, 'base', {
          pan: { x: 0.1, y: 0.2 },
          scale: 3,
          rotation: 0.4,
          focal: { x: 0.3, y: 0.3 },
        })
      },
      'cancel',
    )
    expect(transformOf(store, 'base')).toEqual(before)
    expect(store.getState().canUndo).toBe(false)
  })

  it('undo after Done restores the state from before the session', () => {
    const store = setup([imageLayer('base', INTRINSIC)])
    const before = { ...transformOf(store, 'base') }
    session(store, () => {
      settleGesture(store, 'base', {
        pan: { x: 0, y: 0.15 },
        scale: 2,
        rotation: 0,
        focal: { x: 0.5, y: 0.5 },
      })
    })
    expect(transformOf(store, 'base')).not.toEqual(before)
    store.dispatch({ type: 'history/undo' })
    expect(transformOf(store, 'base')).toEqual(before)
  })

  it('redo restores the completed result', () => {
    const store = setup([imageLayer('base', INTRINSIC)])
    session(store, () => {
      settleGesture(store, 'base', {
        pan: { x: 0, y: 0.15 },
        scale: 2,
        rotation: 0,
        focal: { x: 0.5, y: 0.5 },
      })
    })
    const done = { ...transformOf(store, 'base') }
    store.dispatch({ type: 'history/undo' })
    store.dispatch({ type: 'history/redo' })
    expect(transformOf(store, 'base')).toEqual(done)
  })

  it('a media session never disturbs overlay layers', () => {
    const store = setup([imageLayer('base', INTRINSIC), overlay('sticker', 'sticker')])
    const sticker = { ...transformOf(store, 'sticker') }
    session(store, () => {
      settleGesture(store, 'base', {
        pan: { x: 0.1, y: 0.1 },
        scale: 2,
        rotation: 0.2,
        focal: { x: 0.5, y: 0.5 },
      })
    })
    expect(transformOf(store, 'sticker')).toEqual(sticker)
  })

  it('moving an overlay never disturbs the base media', () => {
    const store = setup([imageLayer('base', INTRINSIC), overlay('sticker', 'sticker')])
    const base = { ...transformOf(store, 'base') }
    store.dispatch({ type: 'layer/transform', id: 'sticker', patch: { x: 0.2, y: 0.8 } })
    expect(transformOf(store, 'base')).toEqual(base)
  })

  it('the settled transform is always inside the pan bounds', () => {
    const store = setup([imageLayer('base', INTRINSIC)])
    session(store, () => {
      settleGesture(store, 'base', {
        pan: { x: 5, y: -5 },
        scale: 1,
        rotation: 0,
        focal: { x: 0.5, y: 0.5 },
      })
    })
    const t = transformOf(store, 'base')
    const bounds = mediaPanBounds(INTRINSIC, CANVAS, t.scale, t.rotation)
    expect(t.x).toBeGreaterThanOrEqual(bounds.minX - 1e-9)
    expect(t.x).toBeLessThanOrEqual(bounds.maxX + 1e-9)
    expect(t.y).toBeGreaterThanOrEqual(bounds.minY - 1e-9)
    expect(t.y).toBeLessThanOrEqual(bounds.maxY + 1e-9)
  })

  it('reset returns to the initial fit inside the session', () => {
    const store = setup([imageLayer('base', INTRINSIC)])
    const fit = initialMediaTransform(INTRINSIC, CANVAS, CONFIG)
    session(store, () => {
      settleGesture(store, 'base', {
        pan: { x: 0, y: 0.2 },
        scale: 3,
        rotation: 0,
        focal: { x: 0.5, y: 0.5 },
      })
      store.dispatch({ type: 'layer/transform', id: 'base', patch: fit })
    })
    expect(transformOf(store, 'base')).toEqual(fit)
    // zoom-then-reset is still one session, so one entry at most
    expect(undoDepth(store)).toBeLessThanOrEqual(1)
  })
})
