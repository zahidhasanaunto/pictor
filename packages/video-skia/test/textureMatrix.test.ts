import { describe, expect, it } from 'vitest'
import {
  DESTINATION_CORNERS,
  decodeTextureMatrix,
  isUsableMatrix,
  mapCorners,
  textureTransformFor,
  type Corner,
} from '../src/textureMatrix'

/**
 * Build a column-major 4×4 from the six affine terms that matter.
 *
 * `U = a·u + c·v + e`, `V = b·u + d·v + f`, exactly as SurfaceTexture defines it.
 */
function matrix(a: number, b: number, c: number, d: number, e: number, f: number) {
  const m = new Array(16).fill(0)
  m[0] = a
  m[1] = b
  m[4] = c
  m[5] = d
  m[10] = 1
  m[12] = e
  m[13] = f
  m[15] = 1
  return m
}

/**
 * The matrices a real decoder produces, measured on a Pixel 7.
 *
 * Every one carries GL's vertical flip: an unrotated clip reads
 * `V = c·(1 − v)`, which is why `d` is negative and `f` positive.
 */
const K = 0.99 // codec alignment: 1080 visible rows of 1088
const ROT0 = matrix(1, 0, 0, -K, 0, K)
const ROT90 = matrix(0, K, 1, 0, 0, 0)
const ROT180 = matrix(-1, 0, 0, K, 1, 0)
const ROT270 = matrix(0, -K, -1, 0, 1, K)

const round = (c: Corner) => ({ u: Math.round(c.u * 100) / 100, v: Math.round(c.v * 100) / 100 })

describe('mapCorners — the flip is removed, so both spaces are top-left', () => {
  it('maps a straight-through source to itself, less the crop', () => {
    // Top-left samples the texture's top-left; the bottom edge stops at 0.99
    // because the last rows are codec padding.
    expect(mapCorners(ROT0).map(round)).toEqual([
      { u: 0, v: 0 },
      { u: 1, v: 0 },
      { u: 1, v: 0.99 },
      { u: 0, v: 0.99 },
    ])
  })

  it('maps a quarter turn so the destination top edge runs down the texture', () => {
    expect(mapCorners(ROT90).map(round)).toEqual([
      { u: 1, v: 0 },
      { u: 1, v: 0.99 },
      { u: 0, v: 0.99 },
      { u: 0, v: 0 },
    ])
  })

  it('maps a half turn to the opposite corner', () => {
    expect(mapCorners(ROT180).map(round)).toEqual([
      { u: 1, v: 0.99 },
      { u: 0, v: 0.99 },
      { u: 0, v: 0 },
      { u: 1, v: 0 },
    ])
  })

  it('maps three quarter turns the other way round from one', () => {
    expect(mapCorners(ROT270).map(round)).toEqual([
      { u: 0, v: 0.99 },
      { u: 0, v: 0 },
      { u: 1, v: 0 },
      { u: 1, v: 0.99 },
    ])
  })

  it('every mapping stays inside the texture', () => {
    for (const m of [ROT0, ROT90, ROT180, ROT270]) {
      for (const corner of mapCorners(m)) {
        expect(corner.u).toBeGreaterThanOrEqual(-1e-6)
        expect(corner.u).toBeLessThanOrEqual(1 + 1e-6)
        expect(corner.v).toBeGreaterThanOrEqual(-1e-6)
        expect(corner.v).toBeLessThanOrEqual(1 + 1e-6)
      }
    }
  })
})

describe('decodeTextureMatrix', () => {
  it('reads each rotation', () => {
    expect(decodeTextureMatrix(ROT0)?.quarterTurns).toBe(0)
    expect(decodeTextureMatrix(ROT90)?.quarterTurns).toBe(1)
    expect(decodeTextureMatrix(ROT180)?.quarterTurns).toBe(2)
    expect(decodeTextureMatrix(ROT270)?.quarterTurns).toBe(3)
  })

  it('reads the crop from whichever coefficient carries each axis', () => {
    // Straight through, the crop is on the diagonal…
    expect(decodeTextureMatrix(ROT0)).toMatchObject({ cropWidth: 1, cropHeight: K })
    // …and under a quarter turn it is on the off-diagonal. Reading the diagonal
    // there would find zero, which is how a rotated clip lost its crop entirely.
    expect(decodeTextureMatrix(ROT90)).toMatchObject({ cropWidth: 1, cropHeight: K })
  })

  it('never reports a mirror for a real rotation', () => {
    for (const m of [ROT0, ROT90, ROT180, ROT270]) {
      expect(decodeTextureMatrix(m)?.mirrored).toBe(false)
    }
  })

  it('detects a genuine mirror', () => {
    // Negating u without a rotation reverses the winding.
    expect(decodeTextureMatrix(matrix(-1, 0, 0, -K, 1, K))?.mirrored).toBe(true)
  })

  it('carries a non-zero offset through', () => {
    // A source cropped on both axes, offset a tenth in from the left.
    const offset = matrix(0.8, 0, 0, -0.8, 0.1, 0.9)
    expect(decodeTextureMatrix(offset)).toMatchObject({
      quarterTurns: 0,
      cropWidth: 0.8,
      cropHeight: 0.8,
      offsetU: 0.1,
    })
  })

  it('keeps a valid zero instead of substituting one', () => {
    // The whole defect in one assertion: the diagonal of a quarter turn is
    // zero, and a `|| 1` fallback would report no rotation and no crop.
    const decoded = decodeTextureMatrix(ROT90)!
    expect(decoded.quarterTurns).not.toBe(0)
    expect(decoded.cropHeight).toBeCloseTo(K, 5)
  })

  it('is null when there is no matrix rather than an invented identity', () => {
    expect(decodeTextureMatrix(undefined)).toBeNull()
    expect(decodeTextureMatrix([])).toBeNull()
    expect(decodeTextureMatrix(new Array(16).fill(0))).toBeNull()
    const nan = matrix(1, 0, 0, -1, 0, 1)
    nan[5] = Number.NaN
    expect(decodeTextureMatrix(nan)).toBeNull()
  })
})

describe('isUsableMatrix', () => {
  it('accepts both a straight-through and a rotated matrix', () => {
    expect(isUsableMatrix(ROT0)).toBe(true)
    expect(isUsableMatrix(ROT90)).toBe(true)
  })

  it('rejects absence, not zeros within a valid matrix', () => {
    expect(isUsableMatrix(undefined)).toBe(false)
    expect(isUsableMatrix(new Array(16).fill(0))).toBe(false)
  })
})

/**
 * Compose a transform list into a 2×3 affine, applied as `T · R · S`.
 *
 * The test does the composition Skia would, so the assertions are about what
 * lands on screen rather than about the shape of an array.
 */
function compose(list: ReturnType<typeof textureTransformFor>) {
  let m = [1, 0, 0, 0, 1, 0] // a b tx / c d ty
  const mul = (n: number[]) => {
    m = [
      m[0]! * n[0]! + m[1]! * n[3]!,
      m[0]! * n[1]! + m[1]! * n[4]!,
      m[0]! * n[2]! + m[1]! * n[5]! + m[2]!,
      m[3]! * n[0]! + m[4]! * n[3]!,
      m[3]! * n[1]! + m[4]! * n[4]!,
      m[3]! * n[2]! + m[4]! * n[5]! + m[5]!,
    ]
  }
  for (const step of list) {
    if ('translateX' in step) mul([1, 0, step.translateX, 0, 1, 0])
    else if ('translateY' in step) mul([1, 0, 0, 0, 1, step.translateY])
    else if ('scaleX' in step) mul([step.scaleX, 0, 0, 0, 1, 0])
    else if ('scaleY' in step) mul([1, 0, 0, 0, step.scaleY, 0])
    else {
      const c = Math.cos(step.rotate)
      const s = Math.sin(step.rotate)
      mul([c, -s, 0, s, c, 0])
    }
  }
  return (x: number, y: number) => ({
    x: m[0]! * x + m[1]! * y + m[2]!,
    y: m[3]! * x + m[4]! * y + m[5]!,
  })
}

describe('textureTransformFor — what actually lands on screen', () => {
  const DW = 400
  const DH = 800

  /**
   * Where each mapped texture corner ends up on the destination.
   *
   * Skia applies the transform to the *geometry*, so the image point that lands
   * at a destination point q is `G⁻¹(q)` — applying `G` to a destination corner
   * would ask the wrong question. The right one: take the texture coordinate
   * `mapCorners` says a corner should show, put it through `G`, and check it
   * lands on that corner. If it does, the region is drawn where it belongs.
   */
  function landsOn(m: readonly number[]) {
    const mapping = decodeTextureMatrix(m)!
    const g = compose(textureTransformFor(mapping, DW, DH))
    return mapCorners(m).map((tex) => {
      const p = g(tex.u * DW, tex.v * DH)
      // `+ 0` normalises negative zero, which a half turn produces and which
      // compares unequal to zero. The same hazard the shipped transform guards.
      return {
        u: Math.round((p.x / DW) * 100) / 100 + 0,
        v: Math.round((p.y / DH) * 100) / 100 + 0,
      }
    })
  }

  /** The destination corners, rounded the same way, for comparison. */
  const DEST = DESTINATION_CORNERS.map((c) => ({ u: c.u, v: c.v }))

  it('leaves an unrotated source exactly where it was, less the crop', () => {
    // The visible region fills the destination: the padded rows, which stopped
    // at 0.99, are scaled out to the bottom edge.
    expect(landsOn(ROT0)).toEqual(DEST)
  })

  it('turns a quarter-turn source upright', () => {
    // The texture's top-right — what the destination's top-left should show —
    // lands on the destination's top-left, and the rest follow round.
    expect(landsOn(ROT90)).toEqual(DEST)
  })

  it('turns a half-turn source upright', () => {
    expect(landsOn(ROT180)).toEqual(DEST)
  })

  it('turns a three-quarter-turn source upright', () => {
    expect(landsOn(ROT270)).toEqual(DEST)
  })

  it('never mirrors: the winding survives every rotation', () => {
    for (const m of [ROT0, ROT90, ROT180, ROT270]) {
      const s = landsOn(m)
      const cross =
        (s[1]!.u - s[0]!.u) * (s[3]!.v - s[0]!.v) - (s[1]!.v - s[0]!.v) * (s[3]!.u - s[0]!.u)
      expect(cross).toBeGreaterThan(0)
    }
  })

  it('places a cropped, offset region across the whole destination', () => {
    // Coded-size cropping with a non-zero origin: the visible window must still
    // fill the destination exactly, or the picture shows codec padding.
    expect(landsOn(matrix(0.8, 0, 0, -0.8, 0.1, 0.9))).toEqual(DEST)
  })

  it('is empty rather than dividing by zero when nothing is visible', () => {
    expect(
      textureTransformFor(
        { quarterTurns: 0, cropWidth: 0, cropHeight: 1, offsetU: 0, offsetV: 0, mirrored: false },
        DW,
        DH,
      ),
    ).toEqual([])
  })
})
