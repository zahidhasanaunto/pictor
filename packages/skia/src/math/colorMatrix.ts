/**
 * Pure color-matrix math for the adjustment chain — runs in plain Node so the
 * composition is unit-testable against fixtures.
 *
 * Matrices are Skia-format 4×5 row-major (20 numbers); the 5th column is a
 * bias added in normalized (0..1) color space.
 *
 * PIPELINE ORDER IS PART OF THE PUBLIC CONTRACT (ARCHITECTURE.md): changing
 * it changes rendered output and is a breaking change. Matrix-stage order:
 *   exposure → brightness → contrast → saturation → warmth → tint → fade
 */
import { type Adjustments } from '@pictor-sdk/core'

export type ColorMatrix = number[] // 20 entries

export const IDENTITY_MATRIX: ColorMatrix = [
  1, 0, 0, 0, 0,
  0, 1, 0, 0, 0,
  0, 0, 1, 0, 0,
  0, 0, 0, 1, 0,
]

/** c = a ∘ b — apply b first, then a. */
export function multiplyColorMatrices(a: ColorMatrix, b: ColorMatrix): ColorMatrix {
  const out: number[] = new Array(20).fill(0)
  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 5; col++) {
      let v = 0
      for (let k = 0; k < 4; k++) v += a[row * 5 + k]! * b[k * 5 + col]!
      if (col === 4) v += a[row * 5 + 4]!
      out[row * 5 + col] = v
    }
  }
  return out
}

// Rec. 709 luma weights, used wherever we need perceptual luminance.
const LR = 0.2126
const LG = 0.7152
const LB = 0.0722

export function brightnessMatrix(v: number): ColorMatrix {
  const o = 0.25 * v
  return [1, 0, 0, 0, o, 0, 1, 0, 0, o, 0, 0, 1, 0, o, 0, 0, 0, 1, 0]
}

export function contrastMatrix(v: number): ColorMatrix {
  const s = 1 + 0.6 * v
  const o = 0.5 * (1 - s)
  return [s, 0, 0, 0, o, 0, s, 0, 0, o, 0, 0, s, 0, o, 0, 0, 0, 1, 0]
}

export function saturationMatrix(v: number): ColorMatrix {
  const s = 1 + v
  const ir = (1 - s) * LR
  const ig = (1 - s) * LG
  const ib = (1 - s) * LB
  return [
    ir + s, ig, ib, 0, 0,
    ir, ig + s, ib, 0, 0,
    ir, ig, ib + s, 0, 0,
    0, 0, 0, 1, 0,
  ]
}

export function warmthMatrix(v: number): ColorMatrix {
  const o = 0.08 * v
  return [1, 0, 0, 0, o, 0, 1, 0, 0, 0.015 * v, 0, 0, 1, 0, -o, 0, 0, 0, 1, 0]
}

export function tintMatrix(v: number): ColorMatrix {
  const o = 0.05 * v
  return [1, 0, 0, 0, o, 0, 1, 0, 0, -o, 0, 0, 1, 0, o, 0, 0, 0, 1, 0]
}

export function exposureMatrix(v: number): ColorMatrix {
  const g = Math.pow(2, v)
  return [g, 0, 0, 0, 0, 0, g, 0, 0, 0, 0, 0, g, 0, 0, 0, 0, 0, 1, 0]
}

/** Faded-film look: lift blacks, compress range. Only positive values act. */
export function fadeMatrix(v: number): ColorMatrix {
  const t = Math.max(0, v)
  const s = 1 - 0.3 * t
  const o = 0.15 * t
  return [s, 0, 0, 0, o, 0, s, 0, 0, o, 0, 0, s, 0, o, 0, 0, 0, 1, 0]
}

const MATRIX_STAGES: Array<[key: keyof Adjustments, build: (v: number) => ColorMatrix]> = [
  ['exposure', exposureMatrix],
  ['brightness', brightnessMatrix],
  ['contrast', contrastMatrix],
  ['saturation', saturationMatrix],
  ['warmth', warmthMatrix],
  ['tint', tintMatrix],
  ['fade', fadeMatrix],
]

/**
 * Compose the matrix-backed adjustments into a single 4×5 product.
 * Returns null when every input is 0 — an adjustment at 0 is a provable
 * no-op (identity ⇒ the render pass is skipped entirely).
 */
export function composeAdjustmentMatrix(adjustments: Adjustments): ColorMatrix | null {
  let result: ColorMatrix | null = null
  for (const [key, build] of MATRIX_STAGES) {
    const value = adjustments[key]
    if (value === undefined || value === 0) continue
    const m = build(clampSigned(value))
    result = result === null ? m : multiplyColorMatrices(m, result)
  }
  return result
}

function clampSigned(v: number): number {
  return Math.max(-1, Math.min(1, v))
}

/** Apply a 4×5 matrix to an rgba color in 0..1 space (for tests/tooling). */
export function applyColorMatrix(
  m: ColorMatrix,
  [r, g, b, a]: [number, number, number, number],
): [number, number, number, number] {
  const dot = (row: number) =>
    m[row * 5]! * r + m[row * 5 + 1]! * g + m[row * 5 + 2]! * b + m[row * 5 + 3]! * a + m[row * 5 + 4]!
  return [dot(0), dot(1), dot(2), dot(3)]
}
