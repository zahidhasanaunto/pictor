import { describe, expect, it } from 'vitest'
import {
  clampCropTransform,
  cropFitScale,
  cropPanBounds,
  focalZoomTransform,
  IDENTITY,
  resistCropTransform,
} from '../src'

const viewport = { width: 1080, height: 1350 }

describe('crop interaction geometry', () => {
  it('computes contain and cover scales for every source orientation', () => {
    expect(cropFitScale({ width: 1080, height: 1350 }, viewport, 'contain')).toBe(1)
    expect(cropFitScale({ width: 1000, height: 1000 }, viewport, 'contain')).toBe(1)
    expect(cropFitScale({ width: 1000, height: 2000 }, viewport, 'contain')).toBeCloseTo(0.625)
    expect(cropFitScale({ width: 1000, height: 1000 }, viewport, 'cover')).toBeCloseTo(1.25)
    expect(cropFitScale({ width: 2000, height: 1000 }, viewport, 'cover')).toBeCloseTo(2.5)
    expect(cropFitScale({ width: 2000, height: 1000 }, viewport, 'contain', Math.PI / 2)).toBeCloseTo(1.25)
    expect(cropFitScale({ width: 2000, height: 1000 }, viewport, 'cover', Math.PI / 2)).toBeCloseTo(2)
  })

  it('keeps the content under an off-centre focal point while zooming', () => {
    const base = { ...IDENTITY, x: 0.45, y: 0.55, scale: 1 }
    const focal = { x: 0.25, y: 0.7 }
    const next = focalZoomTransform(base, 2.5, focal)
    expect((focal.x - next.x) / next.scale).toBeCloseTo((focal.x - base.x) / base.scale)
    expect((focal.y - next.y) / next.scale).toBeCloseTo((focal.y - base.y) / base.scale)
  })

  it('derives legal pan bounds and clamps the settled transform', () => {
    const bounds = cropPanBounds({ width: 1080, height: 1350 }, viewport, 2, 1, 8)
    expect(bounds).toMatchObject({ minX: 0, maxX: 1, minY: 0, maxY: 1 })
    expect(clampCropTransform({ ...IDENTITY, x: -2, y: 3, scale: 20 }, bounds)).toMatchObject({
      x: 0,
      y: 1,
      scale: 8,
    })
  })

  it('uses rotated image bounds for quarter-turn pan limits', () => {
    const min = cropFitScale({ width: 2000, height: 1000 }, viewport, 'contain', Math.PI / 2)
    const bounds = cropPanBounds({ width: 2000, height: 1000 }, viewport, 2, min, 8, Math.PI / 2)
    expect(bounds.minX).toBeCloseTo(0.5)
    expect(bounds.maxX).toBeCloseTo(0.5)
    expect(bounds.minY).toBeCloseTo(0.2)
    expect(bounds.maxY).toBeCloseTo(0.8)
  })

  it('applies resistance while active but settles exactly to bounds', () => {
    const bounds = cropPanBounds({ width: 1080, height: 1350 }, viewport, 1, 1, 8)
    const raw = { ...IDENTITY, x: 0.8, scale: 0.5 }
    const resisted = resistCropTransform(raw, bounds, 0.25)
    expect(resisted.x).toBeGreaterThan(0.5)
    expect(resisted.x).toBeLessThan(0.8)
    expect(resisted.scale).toBeCloseTo(0.875)
    expect(clampCropTransform(resisted, bounds)).toMatchObject({ x: 0.5, scale: 1 })
  })
})
