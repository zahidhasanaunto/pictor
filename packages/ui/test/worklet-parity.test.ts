import {
  composeLayerGesture,
  DEFAULT_LAYER_GESTURE_CONFIG,
  IDENTITY,
  type LayerGestureInput,
  type ResolvedLayerGestureConfig,
  type Transform,
} from '@pictor/core'
import { describe, expect, it } from 'vitest'
import { composeLayerGestureUI } from '../src/gestures/layerGestureWorklet'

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
