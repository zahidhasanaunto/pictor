import { describe, expect, it } from 'vitest'
import { snapImagePlacement } from '../src/math/pixelSnap'
import { type LayerPlacement } from '../src/math/layout'

const row = (i: number): LayerPlacement => ({ cx: 180, cy: (i + 0.5) * 640 / 3,
  width: 360, height: 640 / 3, rotation: 0, flipX: false, flipY: false, ax: 0.5, ay: 0.5 })
describe('opt-in pixel-aligned image cells', () => {
  it('shares exact physical-pixel boundaries at every render scale and device density', () => {
    for (const scale of [0.25, 1, 2.75, 3, 3.125]) {
      const p = [0, 1, 2].map((i) => snapImagePlacement(row(i), scale, true))
      for (const r of p) {
        expect((r.cy - r.height / 2) * scale).toBeCloseTo(Math.round((r.cy - r.height / 2) * scale), 8)
        expect((r.cy + r.height / 2) * scale).toBeCloseTo(Math.round((r.cy + r.height / 2) * scale), 8)
      }
      expect(p[0]!.cy + p[0]!.height / 2).toBeCloseTo(p[1]!.cy - p[1]!.height / 2, 10)
      expect(p[1]!.cy + p[1]!.height / 2).toBeCloseTo(p[2]!.cy - p[2]!.height / 2, 10)
    }
  })
  it('does not change existing photos, rotated layers or non-centred anchors', () => {
    for (const p of [row(0), { ...row(0), rotation: 0.1 }, { ...row(0), ax: 0 }]) {
      expect(snapImagePlacement(p, 1, false)).toBe(p)
    }
    const rotated = { ...row(0), rotation: 0.1 }
    expect(snapImagePlacement(rotated, 1, true)).toBe(rotated)
  })
})
