import { describe, expect, it } from 'vitest'
import { sceneMatrixFor, type SceneMatrix, type VideoTransform } from '../src'

/**
 * The scene matrix, checked against an **independent** corner oracle.
 *
 * The oracle does not build an affine and does not reuse `sceneMatrixFor`. It
 * takes the semantic definition — scale about the box centre, mirror, rotate,
 * then place that centre — and walks each corner through those steps in order.
 * Checking a matrix against another matrix built the same way proves only that
 * the arithmetic was copied faithfully, which is exactly the failure this is
 * meant to catch: the previous convention was self-consistent and displaced
 * every scale, rotation and flip.
 */

type Point = readonly [number, number]

const full = (t: Partial<VideoTransform>): VideoTransform => ({
  x: 0.5,
  y: 0.5,
  scale: 1,
  rotation: 0,
  flipX: false,
  flipY: false,
  ...t,
})

/** Where the four corners of the untransformed box end up, in project units. */
function oracleCorners(t: Partial<VideoTransform>, projectW: number, projectH: number): Point[] {
  const transform = full(t)
  const halfW = projectW / 2
  const halfH = projectH / 2
  const cos = Math.cos(transform.rotation)
  const sin = Math.sin(transform.rotation)
  const corners: Point[] = [
    [0, 0],
    [projectW, 0],
    [projectW, projectH],
    [0, projectH],
  ]
  return corners.map(([x, y]) => {
    // 1. Relative to the box's own centre.
    const dx = x - halfW
    const dy = y - halfH
    // 2. Scale, and mirror, about that centre.
    const sx = dx * (transform.flipX ? -transform.scale : transform.scale)
    const sy = dy * (transform.flipY ? -transform.scale : transform.scale)
    // 3. Rotate about it.
    const rx = sx * cos - sy * sin
    const ry = sx * sin + sy * cos
    // 4. Put the centre where the document asks, converting once.
    return [rx + transform.x * projectW, ry + transform.y * projectH] as const
  })
}

/** Apply a scene matrix to the same four corners. */
function matrixCorners(m: SceneMatrix, projectW: number, projectH: number): Point[] {
  const corners: Point[] = [
    [0, 0],
    [projectW, 0],
    [projectW, projectH],
    [0, projectH],
  ]
  return corners.map(([x, y]) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]] as const)
}

const matrixFor = (t: Partial<VideoTransform>, w: number, h: number) =>
  sceneMatrixFor(full(t), w, h, w / 2, h / 2)

const expectCorners = (t: Partial<VideoTransform>, w: number, h: number) => {
  const got = matrixCorners(matrixFor(t, w, h), w, h)
  const want = oracleCorners(t, w, h)
  for (let i = 0; i < 4; i += 1) {
    expect(got[i]![0]).toBeCloseTo(want[i]![0], 9)
    expect(got[i]![1]).toBeCloseTo(want[i]![1], 9)
  }
  return got
}

const dist = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1])
const centreOf = (c: Point[]): Point => [
  (c[0]![0] + c[2]![0]) / 2,
  (c[0]![1] + c[2]![1]) / 2,
]

/** Portrait, landscape, square. */
const SHAPES: [string, number, number][] = [
  ['portrait', 540, 960],
  ['landscape', 1920, 1080],
  ['square', 720, 720],
]

describe('identity', () => {
  it('is exactly the identity matrix, on every shape', () => {
    for (const [, w, h] of SHAPES) {
      const m = matrixFor({}, w, h)
      // Bit-exact, not close: an interpreter short-circuits on this and the
      // pixel gate is held to max delta 0.
      expect(m).toEqual([1, 0, 0, 1, 0, 0])
    }
  })

  it('leaves every corner where it was', () => {
    for (const [, w, h] of SHAPES) {
      const got = expectCorners({}, w, h)
      expect(got[0]).toEqual([0, 0])
      expect(got[2]).toEqual([w, h])
    }
  })
})

describe('scale is centre-preserving', () => {
  it('keeps the same centre at 0.25x, 0.55x, 1x and 2x', () => {
    for (const [, w, h] of SHAPES) {
      for (const scale of [0.25, 0.55, 1, 2]) {
        const got = expectCorners({ scale }, w, h)
        const [cx, cy] = centreOf(got)
        expect(cx).toBeCloseTo(w / 2, 9)
        expect(cy).toBeCloseTo(h / 2, 9)
      }
    }
  })

  it('scales the box by exactly the factor', () => {
    const got = expectCorners({ scale: 0.55 }, 540, 960)
    expect(dist(got[0]!, got[1]!)).toBeCloseTo(540 * 0.55, 9)
    expect(dist(got[1]!, got[2]!)).toBeCloseTo(960 * 0.55, 9)
  })

  it('puts a 0.55 scale where the convention says, not at twice the offset', () => {
    // The regression this correction exists for: 121..419, never 242..539.
    const got = matrixCorners(matrixFor({ scale: 0.55 }, 540, 960), 540, 960)
    const xs = got.map((p) => p[0])
    expect(Math.min(...xs)).toBeCloseTo(121.5, 6)
    expect(Math.max(...xs)).toBeCloseTo(418.5, 6)
  })
})

describe('flips stay on canvas and mirror', () => {
  it('mirrors horizontally without leaving the frame', () => {
    for (const [, w, h] of SHAPES) {
      const got = expectCorners({ flipX: true }, w, h)
      const xs = got.map((p) => p[0])
      expect(Math.min(...xs)).toBeCloseTo(0, 9)
      expect(Math.max(...xs)).toBeCloseTo(w, 9)
      // Top-left and top-right have swapped.
      expect(got[0]![0]).toBeCloseTo(w, 9)
      expect(got[1]![0]).toBeCloseTo(0, 9)
      expect(got[0]![1]).toBeCloseTo(0, 9)
    }
  })

  it('mirrors vertically without leaving the frame', () => {
    for (const [, w, h] of SHAPES) {
      const got = expectCorners({ flipY: true }, w, h)
      const ys = got.map((p) => p[1])
      expect(Math.min(...ys)).toBeCloseTo(0, 9)
      expect(Math.max(...ys)).toBeCloseTo(h, 9)
      expect(got[0]![1]).toBeCloseTo(h, 9)
      expect(got[3]![1]).toBeCloseTo(0, 9)
    }
  })

  it('mirrors both, which is a half turn', () => {
    for (const [, w, h] of SHAPES) {
      const got = expectCorners({ flipX: true, flipY: true }, w, h)
      expect(got[0]![0]).toBeCloseTo(w, 9)
      expect(got[0]![1]).toBeCloseTo(h, 9)
      expect(got[2]![0]).toBeCloseTo(0, 9)
      expect(got[2]![1]).toBeCloseTo(0, 9)
    }
  })

  it('never collapses the box, which is what an off-canvas flip looked like', () => {
    for (const [, w, h] of SHAPES) {
      for (const t of [{ flipX: true }, { flipY: true }, { flipX: true, flipY: true }]) {
        const got = matrixCorners(matrixFor(t, w, h), w, h)
        const xs = got.map((p) => p[0])
        const ys = got.map((p) => p[1])
        // Some part of the box must intersect the canvas.
        expect(Math.max(...xs)).toBeGreaterThan(0)
        expect(Math.min(...xs)).toBeLessThan(w)
        expect(Math.max(...ys)).toBeGreaterThan(0)
        expect(Math.min(...ys)).toBeLessThan(h)
      }
    }
  })
})

describe('rotation preserves lengths and angles', () => {
  const ANGLES: [string, number][] = [
    ['90', Math.PI / 2],
    ['30', Math.PI / 6],
    ['-135', (-3 * Math.PI) / 4],
  ]

  it('keeps every edge length, on portrait, landscape and square', () => {
    for (const [, w, h] of SHAPES) {
      for (const [, rotation] of ANGLES) {
        const got = expectCorners({ rotation }, w, h)
        // The rotated box is congruent to the original: no shear, no scaling.
        expect(dist(got[0]!, got[1]!)).toBeCloseTo(w, 6)
        expect(dist(got[1]!, got[2]!)).toBeCloseTo(h, 6)
        expect(dist(got[2]!, got[3]!)).toBeCloseTo(w, 6)
        expect(dist(got[3]!, got[0]!)).toBeCloseTo(h, 6)
      }
    }
  })

  it('keeps the corners square', () => {
    for (const [, w, h] of SHAPES) {
      for (const [, rotation] of ANGLES) {
        const got = matrixCorners(matrixFor({ rotation }, w, h), w, h)
        for (let i = 0; i < 4; i += 1) {
          const a = got[i]!
          const b = got[(i + 1) % 4]!
          const c = got[(i + 2) % 4]!
          const u = [b[0] - a[0], b[1] - a[1]]
          const v = [c[0] - b[0], c[1] - b[1]]
          // A shear shows up here and nowhere in the edge lengths alone.
          expect(u[0]! * v[0]! + u[1]! * v[1]!).toBeCloseTo(0, 4)
        }
      }
    }
  })

  it('keeps the centre fixed', () => {
    for (const [, w, h] of SHAPES) {
      for (const [, rotation] of ANGLES) {
        const [cx, cy] = centreOf(matrixCorners(matrixFor({ rotation }, w, h), w, h))
        expect(cx).toBeCloseTo(w / 2, 6)
        expect(cy).toBeCloseTo(h / 2, 6)
      }
    }
  })

  it('turns a quarter turn into the expected corner map', () => {
    const got = matrixCorners(matrixFor({ rotation: Math.PI / 2 }, 540, 960), 540, 960)
    // Portrait rotated a quarter turn is 960 wide and 540 tall, centred.
    const xs = got.map((p) => p[0])
    const ys = got.map((p) => p[1])
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(960, 6)
    expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(540, 6)
  })
})

describe('translation and combinations', () => {
  it('moves the centre to the normalised point, converted once', () => {
    for (const [, w, h] of SHAPES) {
      const got = expectCorners({ x: 0.25, y: 0.75 }, w, h)
      const [cx, cy] = centreOf(got)
      expect(cx).toBeCloseTo(0.25 * w, 9)
      expect(cy).toBeCloseTo(0.75 * h, 9)
    }
  })

  it('matches the oracle for translate + scale + rotate + flip', () => {
    for (const [, w, h] of SHAPES) {
      expectCorners(
        { x: 0.62, y: 0.4, scale: 0.7, rotation: Math.PI / 5, flipX: true },
        w,
        h,
      )
    }
  })

  it('matches the oracle across a sweep of arbitrary transforms', () => {
    for (const [, w, h] of SHAPES) {
      for (const scale of [0.3, 1, 1.8]) {
        for (const rotation of [0, 0.4, -1.2, Math.PI]) {
          for (const flipX of [false, true]) {
            for (const flipY of [false, true]) {
              expectCorners({ x: 0.4, y: 0.6, scale, rotation, flipX, flipY }, w, h)
            }
          }
        }
      }
    }
  })
})

describe('the overlay anchor', () => {
  it('places the centre and leaves the extent to the renderer', () => {
    // Half-extent zero: the resolver cannot know how big a text block is, so the
    // matrix carries only where its centre goes.
    const m = sceneMatrixFor(full({ x: 0.25, y: 0.75 }), 540, 960, 0, 0)
    expect(m[4]).toBeCloseTo(135, 9)
    expect(m[5]).toBeCloseTo(720, 9)
  })
})
