import { describe, expect, it } from 'vitest'
import { resolveExportSize } from '../src/math/exportSize'

const DOC = { width: 1080, height: 1350 }

describe('export dimension clamping', () => {
  it('scale 1 (default) exports at document size', () => {
    expect(resolveExportSize(DOC, { format: 'jpeg' })).toEqual({
      width: 1080,
      height: 1350,
      scale: 1,
    })
  })

  it('spec.scale multiplies', () => {
    expect(resolveExportSize(DOC, { format: 'jpeg', scale: 2 })).toEqual({
      width: 2160,
      height: 2700,
      scale: 2,
    })
  })

  it('maxDimension clamps the longest edge, preserving aspect', () => {
    const r = resolveExportSize(DOC, { format: 'jpeg', scale: 4, maxDimension: 4096 })
    expect(r.height).toBe(4096)
    expect(r.width).toBe(Math.round(4096 * (1080 / 1350)))
    expect(r.scale).toBeCloseTo(4096 / 1350, 9)
  })

  it('maxDimension larger than output is a no-op', () => {
    expect(resolveExportSize(DOC, { format: 'png', maxDimension: 99999 }).width).toBe(1080)
  })

  it('never returns 0-sized output', () => {
    expect(resolveExportSize({ width: 3, height: 3 }, { format: 'png', scale: 0.01 })).toEqual({
      width: 1,
      height: 1,
      scale: 0.01,
    })
  })

  it('rejects non-positive scale', () => {
    expect(() => resolveExportSize(DOC, { format: 'jpeg', scale: 0 })).toThrow(/scale/)
  })
})
