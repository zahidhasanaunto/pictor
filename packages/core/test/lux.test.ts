import { describe, expect, it } from 'vitest'
import {
  defaultLuxAnalyzer,
  effectiveAdjustments,
  luminancePercentile,
  luxAdjustments,
  luxAnalysisEquals,
  luxControlState,
  luxIntensityPatch,
  LUX_ANALYSIS_KEYS,
  mergeAdjustments,
  NEUTRAL_LUX,
  type ImageStatistics,
  type LuxAnalysis,
  type LuxAnalyzer,
  type LuxState,
  deserialize,
  reduce,
  SCHEMA_VERSION,
  serialize,
  type ImageLayerData,
} from '../src'
import { doc, imageLayer } from './helpers'

/** A histogram whose weight sits between `lo` and `hi` (both 0..1). */
function band(lo: number, hi: number, buckets = 64): ImageStatistics {
  const histogram = new Array(buckets).fill(0)
  const from = Math.round(lo * (buckets - 1))
  const to = Math.round(hi * (buckets - 1))
  for (let i = from; i <= to; i++) histogram[i] = 1
  return { histogram }
}

const ANALYSIS: LuxAnalysis = {
  brightnessLift: 0.25,
  shadowLift: 0.5,
  highlightRecovery: 0.4,
  contrastGain: 0.2,
  saturationGain: 0.3,
}

describe('luminancePercentile', () => {
  it('finds where the weight sits', () => {
    const stats = band(0.4, 0.6)
    expect(luminancePercentile(stats, 0.5)).toBeGreaterThan(0.4)
    expect(luminancePercentile(stats, 0.5)).toBeLessThan(0.6)
  })

  it('is neutral for an empty or weightless histogram', () => {
    // Degenerate statistics must produce a neutral proposal, not a wild one.
    expect(luminancePercentile({ histogram: [] }, 0.5)).toBe(0.5)
    expect(luminancePercentile({ histogram: [0, 0, 0] }, 0.5)).toBe(0.5)
  })

  it('is monotonic in the requested fraction', () => {
    const stats = band(0.1, 0.9)
    const low = luminancePercentile(stats, 0.1)
    const mid = luminancePercentile(stats, 0.5)
    const high = luminancePercentile(stats, 0.9)
    expect(low).toBeLessThanOrEqual(mid)
    expect(mid).toBeLessThanOrEqual(high)
  })
})

describe('defaultLuxAnalyzer', () => {
  it('is pure — same statistics, same proposal', () => {
    const stats = band(0.2, 0.5)
    expect(defaultLuxAnalyzer(stats)).toEqual(defaultLuxAnalyzer(stats))
    // and it does not mutate what it is given
    const histogram = [...stats.histogram]
    defaultLuxAnalyzer(stats)
    expect(stats.histogram).toEqual(histogram)
  })

  it('compresses tone for a full-range image, as measured on the linear probe', () => {
    // Device measurement: Lux on the full-range wedge lifted the shadows and
    // pulled the highlights down with both endpoints anchored — symmetric
    // compression. There is no range left to open, so the levels part is
    // essentially inert and the whole correction is the soft tonal rolloff.
    const full = defaultLuxAnalyzer(band(0, 1))
    expect(full.shadowLift).toBeGreaterThan(0)
    expect(full.highlightRecovery).toBeGreaterThan(0)
    expect(full.shadowLift).toBeCloseTo(full.highlightRecovery, 1)
    expect(full.contrastGain).toBeCloseTo(0, 1)
    expect(full.brightnessLift).toBeCloseTo(0, 1)
  })

  it('expands tone for a dark, flat image, as measured on the flat probe', () => {
    // The decisive measurement: the flat probe's top end went *up*, so it gets
    // an expansion with NO highlight recovery — the opposite sign in the
    // highlights from the same control position as the linear probe.
    const dark = defaultLuxAnalyzer(band(0.04, 0.47))
    expect(dark.highlightRecovery).toBe(0)
    expect(dark.contrastGain).toBeGreaterThan(0)
    expect(dark.brightnessLift).toBeGreaterThan(0)
  })

  it('anchors the stretch on the image black point, not on mid-grey', () => {
    // Contrast alone is a gain about mid-grey, so applying it to a dark image
    // pushes the shadows *down* — measured on device (a 10/255 patch fell to
    // 3/255) before the brightness offset existed. Assert the property that
    // fixes it: after brightness and contrast, the image's own darkest tone
    // comes out where it went in.
    //
    // Mirrors the renderer's matrices: contrast is gain 1+0.6v about 0.5,
    // brightness is an offset of 0.25v. Duplicated deliberately — core cannot
    // import them (invariant 5), so this is the parity check.
    for (const [lo, hi] of [[0.04, 0.47], [0, 0.3], [0.2, 0.6], [0.5, 0.9]]) {
      const stats = band(lo!, hi!)
      const a = defaultLuxAnalyzer(stats)
      const black = luminancePercentile(stats, 0.02)
      const gain = 1 + 0.6 * a.contrastGain
      const out = 0.5 + gain * (black - 0.5) + 0.25 * a.brightnessLift
      expect(out).toBeCloseTo(black, 6)
    }
  })

  it('recovers highlights for a bright, clipped image', () => {
    const bright = defaultLuxAnalyzer(band(0.6, 0.98))
    expect(bright.highlightRecovery).toBeGreaterThan(0)
    expect(bright.highlightRecovery).toBeGreaterThan(bright.shadowLift)
  })

  it('caps the stretch so a nearly-uniform image cannot explode', () => {
    const uniform = defaultLuxAnalyzer(band(0.4, 0.4))
    expect(Math.abs(uniform.contrastGain)).toBeLessThanOrEqual(1)
    expect(Math.abs(uniform.brightnessLift)).toBeLessThanOrEqual(1)
    // The cap binds well before the clamp does, so this is a real bound and
    // not just the clamp hiding an unbounded number.
    expect(uniform.contrastGain).toBeLessThan(0.5)
  })

  it('is image-dependent — the decisive property from the research pass', () => {
    // A well-exposed image and a flat dark one must not receive the same
    // proposal; a fixed curve was measured to be wrong on the device.
    expect(defaultLuxAnalyzer(band(0, 1))).not.toEqual(defaultLuxAnalyzer(band(0.04, 0.47)))
  })

  it('stays inside the documented ranges for any histogram', () => {
    for (let lo = 0; lo < 1; lo += 0.1) {
      for (let hi = lo; hi <= 1; hi += 0.1) {
        const a = defaultLuxAnalyzer(band(lo, hi))
        expect(a.shadowLift).toBeGreaterThanOrEqual(0)
        expect(a.shadowLift).toBeLessThanOrEqual(1)
        expect(a.highlightRecovery).toBeGreaterThanOrEqual(0)
        expect(a.highlightRecovery).toBeLessThanOrEqual(1)
        expect(a.saturationGain).toBeGreaterThanOrEqual(0)
        expect(a.saturationGain).toBeLessThanOrEqual(1)
        expect(Math.abs(a.contrastGain)).toBeLessThanOrEqual(1)
        expect(Math.abs(a.brightnessLift)).toBeLessThanOrEqual(1)
      }
    }
  })
})

describe('luxAdjustments', () => {
  it('is an exact no-op at intensity 0', () => {
    // Measured on device: Lux 0 reproduces the input ramp bit-for-bit. The
    // pipeline proves this by skipping the passes entirely, which only holds
    // if every delta is absent rather than merely small.
    expect(luxAdjustments({ intensity: 0, analysis: ANALYSIS })).toEqual({})
    expect(luxAdjustments(undefined)).toEqual({})
  })

  it('is an exact no-op for a neutral analysis at any intensity', () => {
    const flat = luxAdjustments({ intensity: 1, analysis: NEUTRAL_LUX })
    expect(Object.values(flat).every((v) => v === 0)).toBe(true)
  })

  it('scales linearly with intensity', () => {
    const half = luxAdjustments({ intensity: 0.5, analysis: ANALYSIS })
    const full = luxAdjustments({ intensity: 1, analysis: ANALYSIS })
    expect(half.shadows).toBeCloseTo((full.shadows ?? 0) / 2, 10)
    expect(half.highlights).toBeCloseTo((full.highlights ?? 0) / 2, 10)
  })

  it('lifts shadows and pulls highlights back', () => {
    const a = luxAdjustments({ intensity: 1, analysis: ANALYSIS })
    expect(a.shadows).toBeGreaterThan(0)
    expect(a.highlights).toBeLessThan(0)
    expect(a.brightness).toBeGreaterThan(0)
  })

  it('clamps intensity outside 0..1', () => {
    const over = luxAdjustments({ intensity: 4, analysis: ANALYSIS })
    expect(over).toEqual(luxAdjustments({ intensity: 1, analysis: ANALYSIS }))
    expect(luxAdjustments({ intensity: -1, analysis: ANALYSIS })).toEqual({})
    expect(luxAdjustments({ intensity: Number.NaN, analysis: ANALYSIS })).toEqual({})
  })
})

describe('mergeAdjustments', () => {
  it('sums and drops zeroes', () => {
    expect(mergeAdjustments({ shadows: 0.2 }, { shadows: 0.3, contrast: 0.1 })).toEqual({
      shadows: 0.5,
      contrast: 0.1,
    })
    expect(mergeAdjustments({ shadows: 0.2 }, { shadows: -0.2 })).toEqual({})
  })

  it('clamps the sum to the documented -1..1 range', () => {
    expect(mergeAdjustments({ shadows: 0.9 }, { shadows: 0.9 })).toEqual({ shadows: 1 })
    expect(mergeAdjustments({ shadows: -0.9 }, { shadows: -0.9 })).toEqual({ shadows: -1 })
  })
})

describe('effectiveAdjustments', () => {
  it('returns the user adjustments untouched when Lux is absent or zero', () => {
    const user = { contrast: 0.4 }
    expect(effectiveAdjustments(user, undefined)).toBe(user)
    expect(effectiveAdjustments(user, { intensity: 0, analysis: ANALYSIS })).toBe(user)
  })

  it('adds to the user adjustments rather than replacing them', () => {
    // The two are edited independently and in any order, so Lux must be a
    // contribution — a user shadows value survives Lux being applied.
    const merged = effectiveAdjustments({ shadows: 0.2 }, { intensity: 1, analysis: ANALYSIS })
    expect(merged.shadows).toBeCloseTo(0.7, 10)
  })

  it('does not mutate the input', () => {
    const user = { shadows: 0.2 }
    effectiveAdjustments(user, { intensity: 1, analysis: ANALYSIS })
    expect(user).toEqual({ shadows: 0.2 })
  })
})

describe('stored analysis', () => {
  it('renders from the stored proposal, not a fresh one', () => {
    // The whole reason the analysis is serialized: swapping in a different
    // analyzer must not change an existing document's look. Nothing in the
    // render path takes an analyzer, so this is structural — but assert it,
    // because a future "just recompute it" refactor would be silent.
    const stored: LuxState = { intensity: 1, analysis: ANALYSIS }
    const before = effectiveAdjustments({}, stored)

    const rival: LuxAnalyzer = () => ({
      brightnessLift: 1,
      shadowLift: 1,
      highlightRecovery: 1,
      contrastGain: 1,
      saturationGain: 1,
    })
    // Applying a rival analyzer produces a genuinely different proposal…
    expect(rival({ histogram: [1] })).not.toEqual(stored.analysis)
    // …and yet the document renders identically.
    expect(effectiveAdjustments({}, stored)).toEqual(before)
  })
})

describe('document integration', () => {
  it('round-trips through serialization', () => {
    const base = doc(imageLayer('a'))
    const withLux = reduce(base, {
      type: 'layer/patchData',
      id: 'a',
      patch: { color: { lux: { intensity: 0.6, analysis: ANALYSIS } } },
    })
    const restored = deserialize(serialize(withLux))
    expect((restored.layers[0]!.data as ImageLayerData).color.lux).toEqual({
      intensity: 0.6,
      analysis: ANALYSIS,
    })
  })

  it('needs no schema bump — a document without Lux still loads and renders the same', () => {
    // `lux` is additive and optional, so an existing serialized document is
    // read back unchanged and produces exactly the adjustments it always did.
    // Nothing is reinterpreted, so SCHEMA_VERSION stays where it is.
    const base = doc(imageLayer('a'))
    const json = serialize(base)
    expect(JSON.parse(json).schemaVersion).toBe(SCHEMA_VERSION)
    const restored = deserialize(json)
    const data = restored.layers[0]!.data as ImageLayerData
    expect(data.color.lux).toBeUndefined()
    expect(effectiveAdjustments(data.color.adjustments, data.color.lux)).toEqual(
      data.color.adjustments ?? {},
    )
  })

  it('reset deletes the key rather than storing a zero', () => {
    // A zero intensity would render identically, but leaving the analysis
    // behind would resurrect a stale proposal the next time the slider moved.
    const base = reduce(doc(imageLayer('a')), {
      type: 'layer/patchData',
      id: 'a',
      patch: { color: { lux: { intensity: 0.6, analysis: ANALYSIS } } },
    })
    const cleared = reduce(base, {
      type: 'layer/patchData',
      id: 'a',
      patch: { color: { lux: undefined } } as never,
    })
    expect((cleared.layers[0]!.data as ImageLayerData).color.lux).toBeUndefined()
  })
})

describe('luxAnalysisEquals', () => {
  it('notices a change in every field, including brightnessLift', () => {
    // brightnessLift was left out of a renderer-side equality check, so a
    // proposal that differed only in brightness was discarded as unchanged.
    // Assert per key rather than by example, so a new field cannot slip past.
    for (const key of LUX_ANALYSIS_KEYS) {
      const changed = { ...ANALYSIS, [key]: ANALYSIS[key] + 0.25 }
      expect(luxAnalysisEquals(ANALYSIS, changed)).toBe(false)
    }
    expect(luxAnalysisEquals(ANALYSIS, { ...ANALYSIS })).toBe(true)
  })

  it('covers every field the type declares', () => {
    // The key list is derived from an exhaustive Record, so this holds by
    // construction — but assert it too, in case NEUTRAL_LUX and the type drift.
    expect([...LUX_ANALYSIS_KEYS].sort()).toEqual(Object.keys(NEUTRAL_LUX).sort())
  })
})

describe('luxControlState — a slow analysis must not be recorded as neutral', () => {
  it('is not interactive before any analysis exists', () => {
    const state = luxControlState(undefined, null)
    expect(state.interactive).toBe(false)
    expect(state.pending).toBe(true)
    // Crucially not NEUTRAL_LUX: a neutral analysis would render as nothing and
    // then suppress the real proposal forever, because a stored analysis wins.
    expect(state.analysis).toBeNull()
  })

  it('drops an edit that arrives before the analysis does', () => {
    expect(luxIntensityPatch(luxControlState(undefined, null), 0.8)).toBeNull()
  })

  it('becomes interactive as soon as the proposal arrives', () => {
    const state = luxControlState(undefined, ANALYSIS)
    expect(state.interactive).toBe(true)
    expect(state.pending).toBe(false)
    expect(luxIntensityPatch(state, 0.8)).toEqual({ intensity: 0.8, analysis: ANALYSIS })
  })

  it('the whole delayed sequence never persists a neutral analysis', () => {
    // A remote or large image: the user drags while the decode is still in
    // flight, then the analysis lands and they drag again.
    let document = doc(imageLayer('a'))
    const luxOf = () => (document.layers[0]!.data as ImageLayerData).color.lux
    const drag = (proposal: LuxAnalysis | null, intensity: number) => {
      const lux = luxIntensityPatch(luxControlState(luxOf(), proposal), intensity)
      if (!lux) return false
      document = reduce(document, {
        type: 'layer/patchData',
        id: 'a',
        patch: { color: { lux } },
      })
      return true
    }

    expect(drag(null, 0.8)).toBe(false) // dropped — nothing to blend toward yet
    expect(luxOf()).toBeUndefined() // …and nothing was written

    expect(drag(ANALYSIS, 0.8)).toBe(true) // the analysis lands; now it records
    expect(luxOf()!.analysis).toEqual(ANALYSIS)
    expect(luxOf()!.analysis).not.toEqual(NEUTRAL_LUX)

    // and from here the stored analysis is the one that keeps being used
    expect(drag(null, 0.3)).toBe(true)
    expect(luxOf()).toEqual({ intensity: 0.3, analysis: ANALYSIS })
  })

  it('an existing Lux stays editable immediately, without waiting to re-analyze', () => {
    // Reopening a saved document must not disable its own control, and must
    // keep using the analysis the look was approved with.
    const state = luxControlState({ intensity: 0.4, analysis: ANALYSIS }, null)
    expect(state.interactive).toBe(true)
    expect(state.pending).toBe(false)
    expect(luxIntensityPatch(state, 0.9)).toEqual({ intensity: 0.9, analysis: ANALYSIS })
  })

  it('keeps the stored analysis even once a different proposal arrives', () => {
    const rival: LuxAnalysis = { ...ANALYSIS, brightnessLift: 0.9 }
    const state = luxControlState({ intensity: 0.4, analysis: ANALYSIS }, rival)
    expect(state.analysis).toEqual(ANALYSIS)
  })

  it('clamps the intensity it records', () => {
    const state = luxControlState(undefined, ANALYSIS)
    expect(luxIntensityPatch(state, 4)!.intensity).toBe(1)
    expect(luxIntensityPatch(state, -1)!.intensity).toBe(0)
  })
})
