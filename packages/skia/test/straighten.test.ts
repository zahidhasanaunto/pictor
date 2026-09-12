import { describe, expect, it } from 'vitest'
import { straightenCoverScale } from '../src/math/straighten'
import { coverScale, rotationMatrix } from '@pictor-sdk/core'

describe('straighten cover scale', () => {
  it('no rotation → no zoom', () => {
    expect(straightenCoverScale(1080, 1350, 0)).toBe(1)
  })

  it('square at 45° needs √2', () => {
    expect(straightenCoverScale(500, 500, Math.PI / 4)).toBeCloseTo(Math.SQRT2, 10)
  })

  it('90° needs the aspect ratio (long side across the short one)', () => {
    expect(straightenCoverScale(1000, 500, Math.PI / 2)).toBeCloseTo(2, 10)
    expect(straightenCoverScale(500, 1000, Math.PI / 2)).toBeCloseTo(2, 10)
  })

  it('sign of the angle is irrelevant', () => {
    const a = straightenCoverScale(1080, 1350, 0.2)
    expect(straightenCoverScale(1080, 1350, -0.2)).toBeCloseTo(a, 12)
  })

  it('scaled content covers the window: every window corner stays inside', () => {
    const w = 1080
    const h = 720
    for (const rad of [0.05, 0.15, 0.3, Math.PI / 4]) {
      const scale = straightenCoverScale(w, h, rad)
      // rotate window corners by -rad about the centre; they must lie within
      // the content rect scaled by `scale` about the same centre
      const cos = Math.cos(rad)
      const sin = Math.sin(rad)
      for (const [x, y] of [
        [-w / 2, -h / 2],
        [w / 2, -h / 2],
        [w / 2, h / 2],
        [-w / 2, h / 2],
      ] as const) {
        const rx = x * cos + y * sin
        const ry = -x * sin + y * cos
        expect(Math.abs(rx)).toBeLessThanOrEqual((scale * w) / 2 + 1e-9)
        expect(Math.abs(ry)).toBeLessThanOrEqual((scale * h) / 2 + 1e-9)
      }
    }
  })
})

describe('the unified cover generalizes the straighten one', () => {
  it('reproduces straightenCoverScale exactly for pure rotation', () => {
    // Slice 6 replaced `straightenCoverScale` in the render path with one
    // calculation over the whole geometric family. That is only safe if it
    // agrees with the old formula where the old formula applied — otherwise
    // every already-straightened document would render differently.
    for (const [width, height] of [
      [1080, 1350],
      [1080, 1080],
      [1920, 1080],
      [640, 800],
    ]) {
      for (const degrees of [0, 1, 3, 5, 10, 15, -7]) {
        const rad = (degrees * Math.PI) / 180
        const unified = coverScale(rotationMatrix(rad), width!, height!)
        expect(unified).toBeCloseTo(straightenCoverScale(width!, height!, rad), 10)
      }
    }
  })
})
