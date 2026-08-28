import { describe, expect, it } from 'vitest'
import {
  createTiltShift,
  deserialize,
  moveTiltCenter,
  rotateTiltBand,
  scaleTiltRadius,
  needsTiltShift,
  normalizeTiltShift,
  reduce,
  SCHEMA_VERSION,
  serialize,
  tiltShiftBlurAt,
  tiltShiftPatch,
  tiltShiftUniforms,
  MAX_TILT_BLUR,
  type ImageLayerData,
  type TiltShift,
} from '../src'
import { doc, imageLayer } from './helpers'

const radial = (over: Partial<TiltShift> = {}): TiltShift => ({
  ...createTiltShift('radial'),
  ...over,
})
const linear = (over: Partial<TiltShift> = {}): TiltShift => ({
  ...createTiltShift('linear'),
  ...over,
})

describe('createTiltShift', () => {
  it('starts centred, as the reference implementation was measured to', () => {
    // A focus region that starts anywhere else reads as a bug.
    for (const mode of ['radial', 'linear'] as const) {
      const tilt = createTiltShift(mode)
      expect(tilt.mode).toBe(mode)
      expect(tilt.x).toBe(0.5)
      expect(tilt.y).toBe(0.5)
      expect(tilt.blur).toBeGreaterThan(0)
      expect(tilt.radius).toBeGreaterThan(0)
    }
  })
})

describe('needsTiltShift', () => {
  it('is the off switch — zero blur means the pass is skipped', () => {
    // A zero blur mixes an image with itself, so skipping is a provable no-op
    // rather than an optimization.
    expect(needsTiltShift(undefined)).toBe(false)
    expect(needsTiltShift(radial({ blur: 0 }))).toBe(false)
    expect(needsTiltShift(radial({ blur: -1 }))).toBe(false)
    expect(needsTiltShift(radial({ blur: Number.NaN }))).toBe(false)
    expect(needsTiltShift(radial({ blur: 0.01 }))).toBe(true)
  })
})

describe('normalizeTiltShift', () => {
  it('clamps every field into its documented range', () => {
    const wild = normalizeTiltShift({
      mode: 'nonsense' as TiltShift['mode'],
      x: 9,
      y: -9,
      radius: 5,
      feather: -1,
      rotation: Number.NaN,
      blur: 99,
    })
    expect(wild.mode).toBe('radial')
    expect(wild.x).toBe(2)
    expect(wild.y).toBe(-1)
    expect(wild.radius).toBe(1)
    expect(wild.feather).toBe(0)
    expect(wild.rotation).toBe(0)
    expect(wild.blur).toBe(MAX_TILT_BLUR)
  })

  it('lets the focus region sit partly off-frame', () => {
    // A focus band half outside the document is a normal composition, not an
    // error, so the centre is not clamped to 0..1.
    expect(normalizeTiltShift(linear({ y: -0.2 })).y).toBe(-0.2)
  })

  it('is idempotent', () => {
    const once = normalizeTiltShift(radial({ blur: 99, radius: 5 }))
    expect(normalizeTiltShift(once)).toEqual(once)
  })
})

describe('tiltShiftBlurAt', () => {
  it('leaves the focus centre exactly sharp', () => {
    // Measured on the reference implementation: the centre ring was untouched.
    for (const tilt of [radial(), linear(), radial({ feather: 0 })]) {
      expect(tiltShiftBlurAt(tilt, { x: tilt.x, y: tilt.y })).toBe(0)
    }
  })

  it('leaves the whole sharp region exactly sharp, not merely nearly', () => {
    const tilt = radial({ radius: 0.25, feather: 0.125 })
    expect(tiltShiftBlurAt(tilt, { x: 0.5 + 0.24, y: 0.5 })).toBe(0)
    expect(tiltShiftBlurAt(tilt, { x: 0.5, y: 0.5 + 0.24 })).toBe(0)
  })

  it('falls off monotonically outward', () => {
    const tilt = radial({ radius: 0.1, feather: 0.3 })
    let previous = -1
    for (let d = 0; d <= 0.6; d += 0.02) {
      const value = tiltShiftBlurAt(tilt, { x: 0.5 + d, y: 0.5 })
      expect(value).toBeGreaterThanOrEqual(previous)
      previous = value
    }
    expect(previous).toBe(1)
  })

  it('stays inside 0..1 everywhere', () => {
    const tilt = radial({ radius: 0.05, feather: 0.05 })
    for (let x = -0.5; x <= 1.5; x += 0.05) {
      for (let y = -0.5; y <= 1.5; y += 0.05) {
        const v = tiltShiftBlurAt(tilt, { x, y })
        expect(v).toBeGreaterThanOrEqual(0)
        expect(v).toBeLessThanOrEqual(1)
      }
    }
  })

  it('is a hard edge when the feather is zero', () => {
    const tilt = radial({ radius: 0.2, feather: 0 })
    expect(tiltShiftBlurAt(tilt, { x: 0.5 + 0.19, y: 0.5 })).toBe(0)
    expect(tiltShiftBlurAt(tilt, { x: 0.5 + 0.21, y: 0.5 })).toBe(1)
  })

  it('is zero everywhere when the blur is off', () => {
    const tilt = radial({ blur: 0 })
    for (let d = 0; d <= 1; d += 0.1) {
      expect(tiltShiftBlurAt(tilt, { x: d, y: d })).toBe(0)
    }
  })

  it('makes a radial region a circle, not an ellipse, on a non-square document', () => {
    // Stated in document *pixels* so the test cannot be satisfied by whichever
    // aspect convention the implementation happens to use: two points the same
    // number of pixels from the centre, one horizontally and one vertically,
    // must blur by the same amount.
    const [width, height] = [1080, 1350] // a 4:5 post
    const tilt = radial({ radius: 0.1, feather: 0.2 })
    const px = 200
    const horizontal = tiltShiftBlurAt(tilt, { x: 0.5 + px / width, y: 0.5 }, height / width)
    const vertical = tiltShiftBlurAt(tilt, { x: 0.5, y: 0.5 + px / height }, height / width)
    expect(horizontal).toBeGreaterThan(0)
    expect(horizontal).toBeLessThan(1)
    expect(vertical).toBeCloseTo(horizontal, 10)
  })

  it('would fail under the inverted aspect convention', () => {
    // Guards the fix above: passing width/height instead of height/width makes
    // the circle an ellipse, and this asserts the difference is detectable
    // rather than silently absorbed.
    const [width, height] = [1080, 1350]
    const tilt = radial({ radius: 0.1, feather: 0.2 })
    const px = 200
    const correct = tiltShiftBlurAt(tilt, { x: 0.5, y: 0.5 + px / height }, height / width)
    const inverted = tiltShiftBlurAt(tilt, { x: 0.5, y: 0.5 + px / height }, width / height)
    expect(inverted).not.toBeCloseTo(correct, 3)
  })

  it('a linear band is unbounded along its own axis', () => {
    // Rotation 0 is a horizontal band, so moving along x must change nothing.
    const tilt = linear({ radius: 0.1, feather: 0.1 })
    const near = tiltShiftBlurAt(tilt, { x: 0.5, y: 0.7 })
    for (const x of [0, 0.25, 0.75, 1]) {
      expect(tiltShiftBlurAt(tilt, { x, y: 0.7 })).toBeCloseTo(near, 10)
    }
  })

  it('rotates the band', () => {
    const upright = linear({ radius: 0.1, feather: 0.1 })
    const turned = linear({ radius: 0.1, feather: 0.1, rotation: Math.PI / 2 })
    // A point offset in y is blurred by the horizontal band and sharp under
    // the vertical one, and the reverse for a point offset in x.
    expect(tiltShiftBlurAt(upright, { x: 0.5, y: 0.9 })).toBe(1)
    expect(tiltShiftBlurAt(turned, { x: 0.5, y: 0.9 })).toBe(0)
    expect(tiltShiftBlurAt(turned, { x: 0.9, y: 0.5 })).toBe(1)
  })
})

describe('tiltShiftUniforms', () => {
  it('converts to document pixels relative to the width', () => {
    const u = tiltShiftUniforms(radial({ x: 0.5, y: 0.5, radius: 0.25, blur: 0.02 }), 1080, 1350)
    expect(u.center).toEqual([540, 675])
    expect(u.radius).toBe(270)
    expect(u.sigma).toBeCloseTo(21.6, 10)
    expect(u.mode).toBe(0)
  })

  it('scales linearly with the document, which is what keeps preview and export equal', () => {
    const tilt = radial({ radius: 0.25, blur: 0.02 })
    const small = tiltShiftUniforms(tilt, 270, 338)
    const large = tiltShiftUniforms(tilt, 1080, 1350)
    expect(large.radius / small.radius).toBeCloseTo(4, 10)
    expect(large.sigma / small.sigma).toBeCloseTo(4, 10)
  })

  it('gives a horizontal band an upward normal at rotation 0', () => {
    const u = tiltShiftUniforms(linear({ rotation: 0 }), 1000, 1000)
    expect(u.mode).toBe(1)
    expect(u.normal[0]).toBeCloseTo(0, 10)
    expect(u.normal[1]).toBeCloseTo(1, 10)
  })
})

describe('document integration', () => {
  const withTilt = (tilt: TiltShift) =>
    reduce(doc(imageLayer('a')), {
      type: 'layer/patchData',
      id: 'a',
      patch: tiltShiftPatch(tilt) as unknown as Record<string, unknown>,
    })
  const tiltOf = (d: ReturnType<typeof withTilt>) =>
    (d.layers[0]!.data as ImageLayerData).tiltShift

  it('round-trips through serialization', () => {
    const base = withTilt(linear({ x: 0.3, rotation: 0.5 }))
    expect(tiltOf(deserialize(serialize(base)))).toEqual(tiltOf(base))
  })

  it('normalizes on the way in', () => {
    expect(tiltOf(withTilt(radial({ blur: 99 })))!.blur).toBe(MAX_TILT_BLUR)
  })

  it('needs no schema bump — a document without it loads and renders the same', () => {
    const json = serialize(doc(imageLayer('a')))
    expect(JSON.parse(json).schemaVersion).toBe(SCHEMA_VERSION)
    const data = deserialize(json).layers[0]!.data as ImageLayerData
    expect(data.tiltShift).toBeUndefined()
    expect(needsTiltShift(data.tiltShift)).toBe(false)
  })

  it('turning it off deletes the key rather than storing a zero blur', () => {
    const cleared = reduce(withTilt(radial()), {
      type: 'layer/patchData',
      id: 'a',
      patch: tiltShiftPatch(undefined) as never,
    })
    expect(tiltOf(cleared)).toBeUndefined()
  })
})

describe('gesture arithmetic', () => {
  it('moves the centre from the captured origin, never the live value', () => {
    // Re-basing on the live value is what makes a drag drift; the media surface
    // established capture-at-activation and this follows it.
    const origin = radial({ x: 0.5, y: 0.5 })
    expect(moveTiltCenter(origin, 0.1, -0.2)).toMatchObject({ x: 0.6, y: 0.3 })
    // Applying the same total delta once equals applying it once from origin,
    // regardless of anything applied in between.
    const wandered = moveTiltCenter(origin, 0.3, 0.3)
    expect(moveTiltCenter(origin, 0.1, -0.2)).toMatchObject({ x: 0.6, y: 0.3 })
    expect(wandered.x).toBe(0.8)
  })

  it('scales the radius and keeps the feather in proportion', () => {
    // Otherwise a pinch outward turns a soft edge hard as the region grows.
    const origin = radial({ radius: 0.2, feather: 0.1 })
    const grown = scaleTiltRadius(origin, 2)
    expect(grown.radius).toBeCloseTo(0.4, 10)
    expect(grown.feather).toBeCloseTo(0.2, 10)
    expect(grown.feather / grown.radius).toBeCloseTo(origin.feather / origin.radius, 10)
  })

  it('ignores a nonsensical scale rather than collapsing the region', () => {
    const origin = radial({ radius: 0.2 })
    for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(scaleTiltRadius(origin, bad).radius).toBe(0.2)
    }
  })

  it('rotates only a band, since a circle has no orientation', () => {
    expect(rotateTiltBand(linear({ rotation: 0.5 }), 0.25).rotation).toBeCloseTo(0.75, 10)
    expect(rotateTiltBand(radial({ rotation: 0.5 }), 0.25).rotation).toBe(0.5)
  })

  it('clamps whatever a gesture produces', () => {
    expect(scaleTiltRadius(radial({ radius: 0.9 }), 10).radius).toBe(1)
    expect(moveTiltCenter(radial(), 99, 99)).toMatchObject({ x: 2, y: 2 })
  })
})
