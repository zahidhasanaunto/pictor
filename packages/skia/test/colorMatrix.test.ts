import { describe, expect, it } from 'vitest'
import {
  applyColorMatrix,
  brightnessMatrix,
  composeAdjustmentMatrix,
  contrastMatrix,
  exposureMatrix,
  fadeMatrix,
  IDENTITY_MATRIX,
  multiplyColorMatrices,
  saturationMatrix,
} from '../src/math/colorMatrix'

const MID: [number, number, number, number] = [0.5, 0.5, 0.5, 1]

function expectClose(a: number[], b: number[], eps = 1e-9) {
  expect(a.length).toBe(b.length)
  a.forEach((v, i) => expect(Math.abs(v - b[i]!)).toBeLessThan(eps))
}

describe('color matrix composition', () => {
  it('every adjustment at 0 is a provable no-op (matrix = null ⇒ pass skipped)', () => {
    expect(composeAdjustmentMatrix({})).toBeNull()
    expect(
      composeAdjustmentMatrix({
        brightness: 0, contrast: 0, saturation: 0, warmth: 0, tint: 0, exposure: 0, fade: 0,
      }),
    ).toBeNull()
    // 0-valued builders are exact identity too
    expectClose(brightnessMatrix(0), IDENTITY_MATRIX)
    expectClose(contrastMatrix(0), IDENTITY_MATRIX)
    expectClose(saturationMatrix(0), IDENTITY_MATRIX)
    expectClose(exposureMatrix(0), IDENTITY_MATRIX)
    expectClose(fadeMatrix(0), IDENTITY_MATRIX)
  })

  it('identity composition: I ∘ M = M ∘ I = M', () => {
    const m = contrastMatrix(0.5)
    expectClose(multiplyColorMatrices(IDENTITY_MATRIX, m), m)
    expectClose(multiplyColorMatrices(m, IDENTITY_MATRIX), m)
  })

  it('multiplication order matters and matches sequential application', () => {
    const a = brightnessMatrix(0.4) // +0.1 offset
    const b = contrastMatrix(1) // 1.6x around 0.5
    const combined = multiplyColorMatrices(a, b) // b first, then a
    const sequential = applyColorMatrix(a, applyColorMatrix(b, [0.25, 0.5, 0.75, 1]))
    const composed = applyColorMatrix(combined, [0.25, 0.5, 0.75, 1])
    expectClose(composed, sequential)
  })

  it('known fixtures behave', () => {
    // brightness +1 lifts mid-gray by 0.25
    expectClose(applyColorMatrix(brightnessMatrix(1), MID), [0.75, 0.75, 0.75, 1])
    // contrast keeps mid-gray fixed at the 0.5 pivot
    expectClose(applyColorMatrix(contrastMatrix(0.8), MID), MID)
    // contrast +1 stretches: 0.25 → 0.5 - 0.4*... (0.25-0.5)*1.6+0.5 = 0.1
    expectClose(applyColorMatrix(contrastMatrix(1), [0.25, 0.25, 0.25, 1]), [0.1, 0.1, 0.1, 1])
    // exposure +1 doubles
    expectClose(applyColorMatrix(exposureMatrix(1), [0.25, 0.3, 0.1, 1]), [0.5, 0.6, 0.2, 1])
    // saturation -1 produces the Rec709 gray for pure red
    const gray = applyColorMatrix(saturationMatrix(-1), [1, 0, 0, 1])
    expectClose(gray, [0.2126, 0.2126, 0.2126, 1], 1e-6)
    // saturation preserves grays at any strength
    expectClose(applyColorMatrix(saturationMatrix(0.7), MID), MID, 1e-6)
  })

  it('composed pipeline applies stages in the documented order', () => {
    // exposure then brightness: (0.2 * 2) + 0.25 = 0.65 (order swapped would be (0.2+0.25)*2 = 0.9)
    const m = composeAdjustmentMatrix({ exposure: 1, brightness: 1 })!
    expectClose(applyColorMatrix(m, [0.2, 0.2, 0.2, 1]), [0.65, 0.65, 0.65, 1])
  })

  it('alpha never changes', () => {
    const m = composeAdjustmentMatrix({
      brightness: 0.5, contrast: -0.5, saturation: 1, warmth: 1, tint: -1, exposure: 0.5, fade: 1,
    })!
    const [, , , a] = applyColorMatrix(m, [0.3, 0.6, 0.9, 0.42])
    expect(a).toBeCloseTo(0.42, 9)
  })

  it('out-of-range values clamp to -1..1', () => {
    const m = composeAdjustmentMatrix({ brightness: 99 })!
    expectClose(applyColorMatrix(m, MID), [0.75, 0.75, 0.75, 1])
  })
})
