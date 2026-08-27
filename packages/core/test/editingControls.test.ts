import { describe, expect, it } from 'vitest'
import {
  adjustmentResetPatch,
  flipPatch,
  hasAdjustment,
  isFlipped,
} from '../src/editingControls'
import { IDENTITY, type Adjustments, type Transform } from '../src/types'

describe('adjustmentResetPatch', () => {
  it('removes the key rather than storing a zero', () => {
    // `undefined` deletes through the reducer's deep merge, so a reset
    // adjustment leaves no trace in the serialized document
    const patch = adjustmentResetPatch('contrast')
    expect(patch).toEqual({ color: { adjustments: { contrast: undefined } } })
    expect('contrast' in (patch.color!.adjustments as object)).toBe(true)
  })

  it('names only the adjustment being reset', () => {
    // the deep merge leaves siblings alone, which is what keeps reset scoped
    const patch = adjustmentResetPatch('vignette')
    expect(Object.keys(patch.color!.adjustments as object)).toEqual(['vignette'])
  })

  it('produces a distinct patch per key', () => {
    for (const key of ['brightness', 'warmth', 'grain'] as const) {
      expect(Object.keys(adjustmentResetPatch(key).color!.adjustments as object)).toEqual([key])
    }
  })
})

describe('hasAdjustment', () => {
  const adjustments: Adjustments = { contrast: 0.4, vignette: 0, warmth: -0.2 }

  it('is true only for a value that actually changes the image', () => {
    expect(hasAdjustment(adjustments, 'contrast')).toBe(true)
    expect(hasAdjustment(adjustments, 'warmth')).toBe(true)
  })

  it('is false at zero, which renders as a no-op', () => {
    expect(hasAdjustment(adjustments, 'vignette')).toBe(false)
  })

  it('is false when absent, and safe on undefined data', () => {
    expect(hasAdjustment(adjustments, 'grain')).toBe(false)
    expect(hasAdjustment(undefined, 'grain')).toBe(false)
  })
})

describe('flipPatch', () => {
  const upright: Transform = { ...IDENTITY }

  it('toggles one axis and leaves the other alone', () => {
    expect(flipPatch(upright, 'horizontal')).toEqual({ flipX: true })
    expect(flipPatch(upright, 'vertical')).toEqual({ flipY: true })
  })

  it('toggles back off', () => {
    expect(flipPatch({ ...upright, flipX: true }, 'horizontal')).toEqual({ flipX: false })
    expect(flipPatch({ ...upright, flipY: true }, 'vertical')).toEqual({ flipY: false })
  })

  it('is its own inverse', () => {
    let t: Transform = { ...upright }
    for (const axis of ['horizontal', 'vertical'] as const) {
      t = { ...t, ...flipPatch(t, axis) }
      t = { ...t, ...flipPatch(t, axis) }
    }
    expect(t.flipX ?? false).toBe(false)
    expect(t.flipY ?? false).toBe(false)
  })

  it('touches nothing but the flip flags', () => {
    // position, scale and rotation are the user's; flipping must not move the
    // layer or change its size
    const moved: Transform = { x: 0.3, y: 0.7, scale: 2.5, rotation: 0.4 }
    const patch = flipPatch(moved, 'horizontal')
    expect(Object.keys(patch)).toEqual(['flipX'])
  })

  it('composes on a transformed layer without disturbing it', () => {
    const moved: Transform = { x: 0.3, y: 0.7, scale: 2.5, rotation: 0.4, flipY: true }
    const next = { ...moved, ...flipPatch(moved, 'horizontal') }
    expect(next.x).toBe(0.3)
    expect(next.y).toBe(0.7)
    expect(next.scale).toBe(2.5)
    expect(next.rotation).toBe(0.4)
    expect(next.flipX).toBe(true)
    expect(next.flipY).toBe(true)
  })
})

describe('isFlipped', () => {
  it('reports each axis independently', () => {
    expect(isFlipped({ ...IDENTITY }, 'horizontal')).toBe(false)
    expect(isFlipped({ ...IDENTITY, flipX: true }, 'horizontal')).toBe(true)
    expect(isFlipped({ ...IDENTITY, flipX: true }, 'vertical')).toBe(false)
    expect(isFlipped({ ...IDENTITY, flipY: true }, 'vertical')).toBe(true)
  })
})
