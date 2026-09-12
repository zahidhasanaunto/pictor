import { tintingUniforms } from '@pictor-sdk/core'
import { describe, expect, it } from 'vitest'
import { EFFECTS_SHADER_SOURCE, needsEffectsPass } from '../src/shaders/effects'

const REST = {
  highlights: 0,
  shadows: 0,
  vignette: 0,
  grain: 0,
  shadowTintMix: 0,
  highlightTintMix: 0,
}

describe('needsEffectsPass', () => {
  it('skips the pass when everything is at rest', () => {
    expect(needsEffectsPass(REST)).toBe(false)
  })

  it('runs for any single non-zero uniform', () => {
    for (const key of Object.keys(REST) as Array<keyof typeof REST>) {
      expect(needsEffectsPass({ ...REST, [key]: 0.1 })).toBe(true)
    }
  })

  it('runs for a tint even when every adjustment is at rest', () => {
    // Tinting is the only reason the pass exists in a document with no
    // highlights/shadows/vignette/grain, so the gate has to see it.
    const tints = tintingUniforms({ shadows: { color: '#1f8a8a', strength: 0.4 } })
    expect(needsEffectsPass({ ...REST, shadowTintMix: tints.shadows.mix })).toBe(true)
  })

  it('still skips for an inert tint', () => {
    const tints = tintingUniforms({ shadows: { color: '#1f8a8a', strength: 0 } })
    expect(
      needsEffectsPass({
        ...REST,
        shadowTintMix: tints.shadows.mix,
        highlightTintMix: tints.highlights.mix,
      }),
    ).toBe(false)
  })
})

describe('the effects shader source', () => {
  it('declares every uniform the pipeline sets', () => {
    for (const decl of [
      'uniform float highlights;',
      'uniform float shadows;',
      'uniform float vignette;',
      'uniform float grain;',
      'uniform float2 resolution;',
      'uniform float3 shadowTint;',
      'uniform float shadowTintMix;',
      'uniform float3 highlightTint;',
      'uniform float highlightTintMix;',
    ]) {
      expect(EFFECTS_SHADER_SOURCE).toContain(decl)
    }
  })

  it('gates each tint on its own mix uniform', () => {
    // The guard is what makes a zero-strength tint a provable no-op rather than
    // a mix by zero, and it must be per-end so one tint cannot revive the other.
    expect(EFFECTS_SHADER_SOURCE).toContain('if (shadowTintMix != 0.0)')
    expect(EFFECTS_SHADER_SOURCE).toContain('if (highlightTintMix != 0.0)')
  })

  it('rides each tint on the mask that defines its end of the range', () => {
    expect(EFFECTS_SHADER_SOURCE).toContain('mix(c, half3(shadowTint), sMask')
    expect(EFFECTS_SHADER_SOURCE).toContain('mix(c, half3(highlightTint), hMask')
  })
})
