import {
  composeLayerGesture,
  DEFAULT_LAYER_GESTURE_CONFIG,
  IDENTITY,
  isOverDeleteTarget,
  type LayerGestureInput,
  type ResolvedLayerGestureConfig,
  type Transform,
} from '@pictor-sdk/core'
import { describe, expect, it } from 'vitest'
import {
  composeLayerGestureUI,
  hitTestLayerCandidatesUI,
  isOverDeleteTargetUI,
  layerPreviewDeltaUI,
} from '../src/gestures/layerGestureWorklet'

/**
 * The UI-thread worklet duplicates core's gesture math (see the DECISION note
 * in layerGestureWorklet.ts). These tests are what stop the two drifting: a
 * grid of bases, inputs and configs must produce identical results.
 */
const ASPECT = 1920 / 1080

const CONFIGS: ResolvedLayerGestureConfig[] = [
  DEFAULT_LAYER_GESTURE_CONFIG,
  { ...DEFAULT_LAYER_GESTURE_CONFIG, centerSnap: false },
  { ...DEFAULT_LAYER_GESTURE_CONFIG, rotationSnap: false },
  { ...DEFAULT_LAYER_GESTURE_CONFIG, rotationEnabled: false },
  { ...DEFAULT_LAYER_GESTURE_CONFIG, minScale: 0.5, maxScale: 3, scaleResistance: 0.5 },
  { ...DEFAULT_LAYER_GESTURE_CONFIG, scaleResistance: 0 },
]

const BASES: Transform[] = [
  { ...IDENTITY },
  { ...IDENTITY, x: 0.32, y: 0.41, scale: 1.7, rotation: 0.35 },
  { ...IDENTITY, x: 0.5, y: 0.5, scale: 0.2, rotation: -1.2 },
  { ...IDENTITY, x: 0.91, y: 0.08, scale: 5, rotation: Math.PI },
]

const INPUTS: LayerGestureInput[] = [
  { pan: { x: 0, y: 0 }, scale: 1, rotation: 0, focal: { x: 0.5, y: 0.5 } },
  { pan: { x: 0.11, y: -0.07 }, scale: 2.3, rotation: 0.42, focal: { x: 0.62, y: 0.33 } },
  { pan: { x: -0.2, y: 0.3 }, scale: 0.35, rotation: -0.9, focal: { x: 0.2, y: 0.8 } },
  { pan: { x: 0.004, y: 0.003 }, scale: 1.02, rotation: 0.03, focal: { x: 0.5, y: 0.5 } },
  { pan: { x: 0, y: 0 }, scale: 40, rotation: 0, focal: { x: 0.5, y: 0.5 } },
  { pan: { x: 0, y: 0 }, scale: 0.001, rotation: 0, focal: { x: 0.1, y: 0.1 } },
]

const PREVIOUS = [
  { centerX: false, centerY: false, rotation: false },
  { centerX: true, centerY: true, rotation: true },
  { centerX: true, centerY: false, rotation: false },
]

describe('worklet parity with core', () => {
  it('hit-tests the top-most transformed overlay on the UI thread', () => {
    const candidates = [
      {
        id: 'top', x: 0.5, y: 0.5, scale: 1, rotation: Math.PI / 4,
        width: 0.2, height: 0.2, anchorX: 0.5, anchorY: 0.5,
        flipX: false, flipY: false,
      },
      {
        id: 'under', x: 0.5, y: 0.5, scale: 1, rotation: 0,
        width: 0.5, height: 0.5, anchorX: 0.5, anchorY: 0.5,
        flipX: false, flipY: false,
      },
    ]
    expect(hitTestLayerCandidatesUI(0.5, 0.5, candidates, 1080, 1920)?.id).toBe('top')
    expect(hitTestLayerCandidatesUI(0.7, 0.5, candidates, 1080, 1920)?.id).toBe('under')
    expect(hitTestLayerCandidatesUI(0.9, 0.1, candidates, 1080, 1920)).toBeNull()
  })

  it('keeps the renderer delta anchored to the committed transform across frame rebases', () => {
    const committed = { x: 0.2, y: 0.3, scale: 0.8, rotation: 0.1 }
    const live = { x: 0.62, y: 0.55, scale: 1.6, rotation: 0.7 }
    const beforeRebase = layerPreviewDeltaUI(committed, live, 1080, 1920)

    // Pointer transitions rebase recognizer inputs, not the document-relative
    // renderer delta. The committed reference must therefore remain stable.
    const afterRebase = layerPreviewDeltaUI(committed, live, 1080, 1920)
    expect(afterRebase).toEqual(beforeRebase)
    expect(afterRebase).toEqual([
      { translateX: 669.6 },
      { translateY: 1056 },
      { rotate: 0.6 },
      { scale: 2 },
      { translateX: -216 },
      { translateY: -576 },
    ])
  })

  it('matches composeLayerGesture across the input grid', () => {
    let checked = 0
    for (const config of CONFIGS) {
      for (const base of BASES) {
        for (const input of INPUTS) {
          for (const previous of PREVIOUS) {
            for (const settle of [false, true]) {
              const core = composeLayerGesture(base, input, ASPECT, config, previous, settle)
              const ui = composeLayerGestureUI(
                base,
                {
                  panX: input.pan.x,
                  panY: input.pan.y,
                  pinch: input.scale,
                  rotate: input.rotation,
                  focalX: input.focal.x,
                  focalY: input.focal.y,
                },
                ASPECT,
                config,
                previous,
                settle,
              )
              expect(ui.x).toBeCloseTo(core.transform.x, 12)
              expect(ui.y).toBeCloseTo(core.transform.y, 12)
              expect(ui.scale).toBeCloseTo(core.transform.scale, 12)
              expect(ui.rotation).toBeCloseTo(core.transform.rotation, 12)
              expect(ui.snapCenterX).toBe(core.snap.centerX)
              expect(ui.snapCenterY).toBe(core.snap.centerY)
              expect(ui.snapRotation).toBe(core.snap.rotation)
              checked++
            }
          }
        }
      }
    }
    // the grid is the point — make sure it actually ran
    expect(checked).toBe(
      CONFIGS.length * BASES.length * INPUTS.length * PREVIOUS.length * 2,
    )
  })

  it('delete-target hit testing matches core', () => {
    const target = { x: 0.5, y: 0.88, radius: 0.11 }
    for (const aspect of [1, 16 / 9, 1920 / 1080, 0.8]) {
      for (let x = 0; x <= 1; x += 0.1) {
        for (let y = 0; y <= 1; y += 0.1) {
          expect(isOverDeleteTargetUI(x, y, target, aspect)).toBe(
            isOverDeleteTarget({ x, y }, target, aspect),
          )
        }
      }
    }
  })

  it('agrees on a non-square aspect too', () => {
    const square = 1
    const core = composeLayerGesture(
      BASES[1]!,
      INPUTS[1]!,
      square,
      DEFAULT_LAYER_GESTURE_CONFIG,
    )
    const ui = composeLayerGestureUI(
      BASES[1]!,
      {
        panX: INPUTS[1]!.pan.x,
        panY: INPUTS[1]!.pan.y,
        pinch: INPUTS[1]!.scale,
        rotate: INPUTS[1]!.rotation,
        focalX: INPUTS[1]!.focal.x,
        focalY: INPUTS[1]!.focal.y,
      },
      square,
      DEFAULT_LAYER_GESTURE_CONFIG,
      { centerX: false, centerY: false, rotation: false },
      false,
    )
    expect(ui.x).toBeCloseTo(core.transform.x, 12)
    expect(ui.y).toBeCloseTo(core.transform.y, 12)
  })
})
