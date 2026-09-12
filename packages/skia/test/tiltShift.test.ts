import { normalizeTiltShift, tiltShiftBlurAt, tiltShiftUniforms, type TiltShift } from '@pictor-sdk/core'
import { describe, expect, it } from 'vitest'
import { TILT_SHIFT_SHADER_SOURCE } from '../src/shaders/tiltShift'

/**
 * The shader's mask, re-implemented in TypeScript from its own source.
 *
 * Core cannot import SkSL and the GPU cannot be reached from vitest, so the
 * mask exists twice: once in `@pictor-sdk/core` for hit-testing and controls, once
 * in the shader for rendering. This is the parity check that keeps them equal —
 * the same duplication the repo already holds in step for its worklet twins.
 *
 * Kept deliberately close to the SkSL, in document pixels, so a reader can
 * diff the two by eye.
 */
function shaderMask(
  u: ReturnType<typeof tiltShiftUniforms>,
  x: number,
  y: number,
): number {
  const dx = x - u.center[0]
  const dy = y - u.center[1]
  const dist =
    u.mode < 0.5 ? Math.hypot(dx, dy) : Math.abs(dx * u.normal[0] + dy * u.normal[1])
  if (u.feather <= 0) return dist <= u.radius ? 0 : 1
  const t = Math.min(1, Math.max(0, (dist - u.radius) / u.feather))
  return t * t * (3 - 2 * t)
}

const WIDTH = 1080
const HEIGHT = 1350

const tilt = (over: Partial<TiltShift>): TiltShift =>
  normalizeTiltShift({
    mode: 'radial',
    x: 0.5,
    y: 0.5,
    radius: 0.2,
    feather: 0.15,
    rotation: 0,
    blur: 0.02,
    ...over,
  })

describe('core and shader masks agree', () => {
  const cases: TiltShift[] = [
    tilt({}),
    tilt({ feather: 0 }),
    tilt({ radius: 0.05, feather: 0.4 }),
    tilt({ x: 0.2, y: 0.8 }),
    tilt({ mode: 'linear' }),
    tilt({ mode: 'linear', rotation: Math.PI / 3 }),
    tilt({ mode: 'linear', x: 0.3, y: 0.3, rotation: -0.7, feather: 0.02 }),
  ]

  it('produce the same mask across the document', () => {
    for (const t of cases) {
      const u = tiltShiftUniforms(t, WIDTH, HEIGHT)
      for (let ix = 0; ix <= 10; ix++) {
        for (let iy = 0; iy <= 10; iy++) {
          const nx = ix / 10
          const ny = iy / 10
          const fromCore = tiltShiftBlurAt(t, { x: nx, y: ny }, HEIGHT / WIDTH)
          const fromShader = shaderMask(u, nx * WIDTH, ny * HEIGHT)
          expect(fromShader).toBeCloseTo(fromCore, 10)
        }
      }
    }
  })

  it('agree that the focus centre is exactly sharp', () => {
    for (const t of cases) {
      const u = tiltShiftUniforms(t, WIDTH, HEIGHT)
      expect(shaderMask(u, u.center[0], u.center[1])).toBe(0)
      expect(tiltShiftBlurAt(t, { x: t.x, y: t.y }, HEIGHT / WIDTH)).toBe(0)
    }
  })

  it('agree at every scale, which is what makes preview equal export', () => {
    // The same normalized point must give the same mask whether the document is
    // rendered small or large; nothing in the chain knows its own pixel size.
    for (const t of cases) {
      const small = tiltShiftUniforms(t, WIDTH / 4, HEIGHT / 4)
      const large = tiltShiftUniforms(t, WIDTH, HEIGHT)
      for (let i = 0; i <= 20; i++) {
        const n = i / 20
        expect(shaderMask(small, n * (WIDTH / 4), n * (HEIGHT / 4))).toBeCloseTo(
          shaderMask(large, n * WIDTH, n * HEIGHT),
          10,
        )
      }
    }
  })
})

describe('the tilt-shift shader source', () => {
  it('declares both children and every uniform the pipeline sets', () => {
    for (const decl of [
      'uniform shader image;',
      'uniform shader blurred;',
      'uniform float mode;',
      'uniform float2 center;',
      'uniform float radius;',
      'uniform float feather;',
      'uniform float2 normal;',
    ]) {
      expect(TILT_SHIFT_SHADER_SOURCE).toContain(decl)
    }
  })

  it('returns the sharp sample untouched inside the focus region', () => {
    // Not `mix(a, b, 0)` — an explicit early return, so the focus region is
    // bit-identical rather than merely arithmetically equal.
    expect(TILT_SHIFT_SHADER_SOURCE).toContain('if (t <= 0.0) { return image.eval(xy); }')
  })
})
