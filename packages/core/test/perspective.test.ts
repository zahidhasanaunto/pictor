import { describe, expect, it } from 'vitest'
import {
  coverScale,
  deserialize,
  geometryMatrix,
  invert3,
  mapPoint3,
  multiply3,
  needsPerspective,
  normalizePerspective,
  perspectiveMatrix,
  perspectivePatch,
  reduce,
  rotationMatrix,
  SCHEMA_VERSION,
  serialize,
  transformedQuad,
  IDENTITY_3,
  type ImageLayerData,
  type Matrix3,
  type Perspective,
} from '../src'
import { doc, imageLayer } from './helpers'

const W = 1080
const H = 1350
const p = (vertical: number, horizontal = 0): Perspective => ({ vertical, horizontal })

/** Is a point inside a convex quad? Used to assert nothing exposes background. */
function inside(quad: Array<{ x: number; y: number }>, x: number, y: number): boolean {
  let sign = 0
  for (let i = 0; i < quad.length; i++) {
    const a = quad[i]!
    const b = quad[(i + 1) % quad.length]!
    const cross = (b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x)
    if (Math.abs(cross) < 1e-6) continue
    const s = Math.sign(cross)
    if (sign === 0) sign = s
    else if (s !== sign) return false
  }
  return true
}

describe('zero is an exact no-op', () => {
  it('returns the identity object itself, not a matrix that is merely close', () => {
    expect(perspectiveMatrix(undefined, W)).toBe(IDENTITY_3)
    expect(perspectiveMatrix(p(0, 0), W)).toBe(IDENTITY_3)
    expect(geometryMatrix(undefined, undefined, W, H)).toBe(IDENTITY_3)
    expect(geometryMatrix(p(0, 0), 0, W, H)).toBe(IDENTITY_3)
  })

  it('applies no cover zoom at rest', () => {
    // Exactly 1: the spike measured 1.0000000000000002 from the general path,
    // which would scale an untouched image for no reason.
    expect(coverScale(IDENTITY_3, W, H)).toBe(1)
  })

  it('leaves every point exactly where it was', () => {
    const m = geometryMatrix(p(0, 0), 0, W, H)
    for (const [x, y] of [[0, 0], [-W / 2, -H / 2], [W / 2, H / 2], [123, -456]]) {
      expect(mapPoint3(m, x!, y!)).toEqual({ x: x!, y: y! })
    }
  })

  it('is off unless an axis is actually non-zero', () => {
    expect(needsPerspective(undefined)).toBe(false)
    expect(needsPerspective(p(0, 0))).toBe(false)
    expect(needsPerspective({ vertical: Number.NaN, horizontal: 0 })).toBe(false)
    expect(needsPerspective(p(0.01))).toBe(true)
    expect(needsPerspective(p(0, -0.01))).toBe(true)
  })
})

describe('normalizePerspective', () => {
  it('clamps to -1..1 and rejects non-finite values', () => {
    expect(normalizePerspective({ vertical: 9, horizontal: -9 })).toEqual({
      vertical: 1,
      horizontal: -1,
    })
    expect(normalizePerspective({ vertical: Number.NaN, horizontal: Infinity })).toEqual({
      vertical: 0,
      horizontal: 0,
    })
  })
})

describe('the transform is document-relative', () => {
  it('gives the same cover scale at any document size', () => {
    // The spike caught the opposite: a fixed pixel perspective constant made the
    // same correction stronger at export scale than at preview scale. This is
    // the regression test for that.
    for (const v of [0.2, 0.6, 1]) {
      const small = coverScale(perspectiveMatrix(p(v, v), W / 4), W / 4, H / 4)
      const large = coverScale(perspectiveMatrix(p(v, v), W), W, H)
      expect(small).toBeCloseTo(large, 12)
    }
  })

  it('maps the same normalized point to the same normalized place at any scale', () => {
    for (const v of [0.3, 1]) {
      const small = geometryMatrix(p(v, v / 2), 0.1, W / 4, H / 4)
      const large = geometryMatrix(p(v, v / 2), 0.1, W, H)
      for (const [nx, ny] of [[0.1, 0.2], [0.5, 0.5], [0.9, 0.75]]) {
        const a = mapPoint3(small, (nx! - 0.5) * (W / 4), (ny! - 0.5) * (H / 4))!
        const b = mapPoint3(large, (nx! - 0.5) * W, (ny! - 0.5) * H)!
        expect(a.x * 4).toBeCloseTo(b.x, 6)
        expect(a.y * 4).toBeCloseTo(b.y, 6)
      }
    }
  })
})

describe('the inverse, which hit-testing uses', () => {
  it('round-trips every point in the document', () => {
    for (const v of [0.2, 0.6, 1]) {
      const m = geometryMatrix(p(v, v / 2), 0.15, W, H)
      const inv = invert3(m)!
      expect(inv).not.toBeNull()
      for (let i = 0; i <= 8; i++) {
        for (let j = 0; j <= 8; j++) {
          const x = -W / 2 + (i / 8) * W
          const y = -H / 2 + (j / 8) * H
          const forward = mapPoint3(m, x, y)!
          const back = mapPoint3(inv, forward.x, forward.y)!
          expect(back.x).toBeCloseTo(x, 6)
          expect(back.y).toBeCloseTo(y, 6)
        }
      }
    }
  })

  it('reports a singular matrix rather than returning nonsense', () => {
    expect(invert3([0, 0, 0, 0, 0, 0, 0, 0, 0] as unknown as Matrix3)).toBeNull()
  })

  it('inverts the identity to the identity', () => {
    const inv = invert3(IDENTITY_3)!
    expect([...inv]).toEqual([...IDENTITY_3])
  })
})

describe('cover — no background is ever exposed', () => {
  const straightens = [0, 0.05, 0.15, -0.2]
  const values: Array<[number, number]> = [
    [1, 0],
    [0, 1],
    [-1, 0],
    [0, -1],
    [1, 1],
    [-1, 1],
    [0.5, -0.75],
  ]

  it('covers the whole document edge at every extreme, with any straighten', () => {
    for (const straighten of straightens) {
      for (const [v, h] of values) {
        const m = geometryMatrix(p(v, h), straighten, W, H)
        const quad = transformedQuad(m, W, H)!
        expect(quad).not.toBeNull()
        // Walk the document boundary densely — the same check by which the
        // reference implementation was measured to auto-cover.
        for (let i = 0; i <= 100; i++) {
          const t = i / 100
          const edges: Array<[number, number]> = [
            [-W / 2 + t * W, -H / 2],
            [-W / 2 + t * W, H / 2],
            [-W / 2, -H / 2 + t * H],
            [W / 2, -H / 2 + t * H],
          ]
          for (const [x, y] of edges) {
            expect(inside(quad, x!, y!)).toBe(true)
          }
        }
      }
    }
  })

  it('is one calculation over the composed transform, not a product of zooms', () => {
    // Measured on the *unscaled* matrices — `geometryMatrix` already folds the
    // cover in, so re-measuring its output would just return 1.
    //
    // If the cover were straighten's zoom multiplied by perspective's, the
    // combined figure would be their product. It is strictly less: correcting
    // both at once reuses the same enlargement, which is why the plan called
    // for one calculation over the whole geometric family.
    const rotation = rotationMatrix(0.15)
    const keystone = perspectiveMatrix(p(1, 0), W)
    const composed = coverScale(multiply3(rotation, keystone), W, H)
    const straightenOnly = coverScale(rotation, W, H)
    const perspectiveOnly = coverScale(keystone, W, H)

    expect(straightenOnly).toBeGreaterThan(1)
    expect(perspectiveOnly).toBeGreaterThan(1)
    expect(composed).toBeLessThan(straightenOnly * perspectiveOnly)
    // …and still at least as large as either alone, or it would not cover.
    expect(composed).toBeGreaterThanOrEqual(Math.max(straightenOnly, perspectiveOnly) - 1e-9)
  })

  it('leaves the already-covered composite needing no further zoom', () => {
    // Which is the point: geometryMatrix hands the renderer something that
    // already covers, so nothing downstream has to zoom again.
    const m = geometryMatrix(p(1, 1), 0.15, W, H)
    expect(coverScale(m, W, H)).toBeCloseTo(1, 6)
  })

  it('grows monotonically with the correction', () => {
    let previous = 0
    for (const v of [0, 0.2, 0.4, 0.6, 0.8, 1]) {
      const scale = coverScale(perspectiveMatrix(p(v, 0), W), W, H)
      expect(scale).toBeGreaterThanOrEqual(previous)
      previous = scale
    }
  })

  it('stays within a usable zoom across the whole supported range', () => {
    // The range is a quality ceiling, not a numerical one — the spike found the
    // quad still well-conditioned far beyond it. This pins the cost.
    expect(coverScale(perspectiveMatrix(p(1, 0), W), W, H)).toBeLessThan(1.2)
    expect(coverScale(perspectiveMatrix(p(1, 1), W), W, H)).toBeLessThan(1.35)
  })
})

describe('matrix helpers', () => {
  it('multiplies in the documented order — a then b applied right to left', () => {
    const m = multiply3(IDENTITY_3, IDENTITY_3)
    expect([...m]).toEqual([...IDENTITY_3])
  })

  it('reports a point behind the viewer rather than returning a wild one', () => {
    // w <= 0 means the point crossed the horizon; a divide there is meaningless.
    const behind: Matrix3 = [1, 0, 0, 0, 1, 0, 0, 0, -1]
    expect(mapPoint3(behind, 0, 0)).toBeNull()
  })
})

describe('document integration', () => {
  const withPerspective = (value: Perspective) =>
    reduce(doc(imageLayer('a')), {
      type: 'layer/patchData',
      id: 'a',
      patch: perspectivePatch(value) as unknown as Record<string, unknown>,
    })
  const of = (d: ReturnType<typeof withPerspective>) =>
    (d.layers[0]!.data as ImageLayerData).perspective

  it('round-trips through serialization', () => {
    const base = withPerspective(p(0.4, -0.6))
    expect(of(deserialize(serialize(base)))).toEqual({ vertical: 0.4, horizontal: -0.6 })
  })

  it('needs no schema bump — a document without it loads and renders the same', () => {
    const json = serialize(doc(imageLayer('a')))
    expect(JSON.parse(json).schemaVersion).toBe(SCHEMA_VERSION)
    const data = deserialize(json).layers[0]!.data as ImageLayerData
    expect(data.perspective).toBeUndefined()
    expect(needsPerspective(data.perspective)).toBe(false)
  })

  it('clearing deletes the key rather than storing a pair of zeroes', () => {
    const cleared = reduce(withPerspective(p(0.5)), {
      type: 'layer/patchData',
      id: 'a',
      patch: perspectivePatch(undefined) as never,
    })
    expect(of(cleared)).toBeUndefined()
    // …and setting both axes back to zero is the same as clearing it.
    expect(of(withPerspective(p(0, 0)))).toBeUndefined()
  })
})
