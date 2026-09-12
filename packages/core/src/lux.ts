import { type Adjustments, type LuxAnalysis, type LuxState } from './types'

/**
 * Lux — an analyzer that proposes a correction from the image, plus a scalar
 * that blends toward it.
 *
 * Measurement of Instagram's Lux (see `docs/research/photo-editor-ux.md`)
 * showed it is **image-dependent**: the same slider position pulls highlights
 * down on a well-exposed photograph and pushes them up on a dark, flat one. A
 * fixed curve cannot do both, so Lux is two pieces — a proposal derived from
 * image statistics, and an intensity that blends the unmodified image toward
 * that proposal.
 *
 * Core owns the *contract* and the default analyzer, because the analysis is
 * pure arithmetic over a histogram. Core cannot **gather** that histogram —
 * that needs decoded pixels — so `@pictor-sdk/skia` supplies the statistics, and a
 * host may inject its own analyzer.
 *
 * @experimental
 */

/** Luminance statistics an analyzer reasons about. Renderer-supplied. */
export interface ImageStatistics {
  /**
   * Luminance histogram. Any bucket count; values are relative weights and
   * need not be normalized. Bucket `i` covers luminance `i/n .. (i+1)/n`.
   */
  histogram: readonly number[]
}

/** A pure, deterministic proposal from image statistics. Injectable. */
export type LuxAnalyzer = (stats: ImageStatistics) => LuxAnalysis

/**
 * Every field of a {@link LuxAnalysis}, as a value.
 *
 * Declared as an exhaustive `Record` rather than a hand-written array so that
 * adding a field to `LuxAnalysis` fails to compile until it is listed here —
 * which is what stops equality checks and diffs from silently ignoring it.
 * `brightnessLift` was omitted from an equality check exactly this way.
 */
const LUX_ANALYSIS_FIELDS: Record<keyof LuxAnalysis, true> = {
  brightnessLift: true,
  shadowLift: true,
  highlightRecovery: true,
  contrastGain: true,
  saturationGain: true,
}

/** The keys of {@link LuxAnalysis}. Complete by construction. */
export const LUX_ANALYSIS_KEYS = Object.keys(LUX_ANALYSIS_FIELDS) as ReadonlyArray<
  keyof LuxAnalysis
>

/**
 * Whether two proposals are the same, across **every** field.
 *
 * Renderers use this to decide whether a re-analysis changed anything; missing
 * a field there means a stale proposal is kept forever.
 */
export function luxAnalysisEquals(a: LuxAnalysis, b: LuxAnalysis): boolean {
  return LUX_ANALYSIS_KEYS.every((key) => a[key] === b[key])
}

/** What a Lux control may do, given what is stored and what has been analyzed. */
export interface LuxControlState {
  /** False while there is nothing real to blend toward. The control must not act. */
  interactive: boolean
  /** True while an analysis is still being computed for a document without Lux. */
  pending: boolean
  /**
   * The analysis any edit must be written against, or `null` when there is
   * none yet.
   *
   * Never a neutral placeholder. An intensity stored against a neutral analysis
   * renders as nothing *and* suppresses the real proposal forever, because the
   * stored analysis deliberately wins from then on — so a slow decode (a remote
   * or large image) would silently produce a permanently dead Lux.
   */
  analysis: LuxAnalysis | null
}

/**
 * What the Lux control should do right now.
 *
 * A document that already has Lux is editable immediately and never waits on a
 * fresh analysis: the stored one is the one that must be used. Only a document
 * with no Lux yet has to wait, and only until its first proposal arrives.
 */
export function luxControlState(
  stored: LuxState | undefined,
  proposal: LuxAnalysis | null | undefined,
): LuxControlState {
  if (stored) return { interactive: true, pending: false, analysis: stored.analysis }
  if (proposal) return { interactive: true, pending: false, analysis: proposal }
  return { interactive: false, pending: true, analysis: null }
}

/**
 * The patch that sets Lux intensity, or `null` when the edit must be dropped.
 *
 * Returning `null` rather than falling back to a neutral analysis is the whole
 * point: an edit that arrives before the image has been analyzed has nothing
 * truthful to record, so it is discarded instead of poisoning the document.
 */
export function luxIntensityPatch(
  state: LuxControlState,
  intensity: number,
): { intensity: number; analysis: LuxAnalysis } | null {
  if (!state.interactive || !state.analysis) return null
  return { intensity: clamp01(intensity), analysis: state.analysis }
}

/** A proposal that changes nothing. */
export const NEUTRAL_LUX: LuxAnalysis = {
  brightnessLift: 0,
  shadowLift: 0,
  highlightRecovery: 0,
  contrastGain: 0,
  saturationGain: 0,
}

/**
 * How hard a tone is pressed against its end of the range, 0..1.
 *
 * `distance` is how far the 2nd (or 98th) percentile sits from the endpoint.
 * Inside the bottom 5% counts as clipping; beyond that, nothing.
 */
const clipping = (distance: number) => clamp01((0.05 - distance) / 0.05)

/**
 * How much of a full levels stretch Lux performs at intensity 1.
 *
 * Not derived — chosen. The device probes only fix the *shape* of the
 * correction, not its size: Instagram's own magnitude on the same synthetic
 * probes is only ~4/255, which is far too subtle to be a useful control on a
 * real photograph, and the research pass recorded that its magnitude is
 * uncalibrated. 0.15 puts a flat probe's top patch up by ~16/255 — clearly
 * visible, still short of looking processed. Calibrating this against real
 * photographs needs a licensed or generated photographic fixture.
 */
const LEVELS_STRENGTH = 0.15

/** Cap the stretch so a nearly-uniform image cannot explode into posterization. */
const MAX_STRETCH = 2

/** The same restraint applied to the shadow/highlight rolloff. */
const TONAL_STRENGTH = 0.5

/** `contrastMatrix` in @pictor-sdk/skia: gain = 1 + 0.6·v about 0.5. */
const CONTRAST_PER_UNIT = 0.6

/** `brightnessMatrix` in @pictor-sdk/skia: offset = 0.25·v. */
const BRIGHTNESS_PER_UNIT = 0.25

const clamp01 = (v: number) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0)
const clampSigned = (v: number) => (Number.isFinite(v) ? Math.min(1, Math.max(-1, v)) : 0)

/**
 * The luminance below which `fraction` of the image's weight falls.
 *
 * Returns a value in 0..1. An empty or weightless histogram yields the
 * midpoint, which makes every downstream proposal neutral rather than wild.
 */
export function luminancePercentile(stats: ImageStatistics, fraction: number): number {
  const buckets = stats.histogram
  const n = buckets.length
  if (n === 0) return 0.5
  let total = 0
  for (const w of buckets) total += Math.max(0, w)
  if (total <= 0) return 0.5
  const target = total * clamp01(fraction)
  let seen = 0
  for (let i = 0; i < n; i++) {
    seen += Math.max(0, buckets[i]!)
    if (seen >= target) return (i + 0.5) / n
  }
  return 1
}

/**
 * The default proposal.
 *
 * Reads where the image's tones actually sit and proposes the correction that
 * would open them out: lift the shadows when the dark end is crushed, recover
 * the highlights when the bright end is clipped, add contrast when the image
 * occupies too little of the range and remove it when it occupies too much,
 * and lift saturation slightly for a flat image.
 *
 * Deterministic — the same statistics always give the same proposal — which is
 * what makes it safe to store the result and render from that forever after.
 */
export const defaultLuxAnalyzer: LuxAnalyzer = (stats) => {
  const black = luminancePercentile(stats, 0.02)
  const white = luminancePercentile(stats, 0.98)
  const mid = luminancePercentile(stats, 0.5)
  const range = Math.max(0.02, white - black)

  // ── The levels part: open the tones the image actually uses ──
  //
  // A full stretch would map [black, white] onto the whole range. Lux does a
  // *fraction* of that, anchored at the image's own black point so the darkest
  // tone stays put and everything above it opens upward. Anchoring matters:
  // measured on device, a dark image stretched about mid-grey instead had its
  // shadows crushed further, which is the opposite of what Lux should do.
  //
  //   v → black + gain · (v − black)
  //
  // The gain is expressed through `contrast` (a gain about 0.5) plus the
  // `brightness` offset that moves the pivot from 0.5 onto the black point.
  const gain = 1 + LEVELS_STRENGTH * (Math.min(MAX_STRETCH, 1 / range) - 1)
  const contrastGain = clampSigned((gain - 1) / CONTRAST_PER_UNIT)
  const brightnessLift = clampSigned(((0.5 - black) * (gain - 1)) / BRIGHTNESS_PER_UNIT)

  // ── The tonal part: pull back what is pressed against the ends ──
  //
  // Independent of the stretch, and soft: these run through the effects pass,
  // which rolls off rather than clipping, so they compress a full-range image
  // without moving its endpoints. Both are keyed to *clipping*, never to
  // brightness — the decisive device measurement was that a dark image whose
  // highlights are nowhere near white gets no highlight recovery at all, and
  // its top end goes up rather than down.
  const shadowLift = TONAL_STRENGTH * clamp01(0.5 * clipping(black) + (0.5 - mid))
  const highlightRecovery = TONAL_STRENGTH * clamp01(0.5 * clipping(1 - white) + (mid - 0.5))

  // Flat images tend to read as desaturated once they are opened out.
  const saturationGain = clamp01((1 - range) * 0.4)

  return { brightnessLift, contrastGain, shadowLift, highlightRecovery, saturationGain }
}

/**
 * The adjustment deltas Lux contributes at a given intensity.
 *
 * Lux adds no render pass of its own: it lands on the adjustments the pipeline
 * already applies, so preview and export agree by construction and every
 * existing no-op guarantee still holds. At intensity 0 every delta is exactly
 * 0, so the pipeline skips the same passes it would have skipped anyway.
 */
export function luxAdjustments(lux: LuxState | undefined): Adjustments {
  if (!lux) return {}
  const t = clamp01(lux.intensity)
  if (t === 0) return {}
  const a = lux.analysis
  return {
    brightness: clampSigned(a.brightnessLift) * t,
    contrast: clampSigned(a.contrastGain) * t,
    shadows: clampSigned(a.shadowLift) * t,
    highlights: -clampSigned(a.highlightRecovery) * t,
    saturation: clampSigned(a.saturationGain) * t,
  }
}

/**
 * Sum two adjustment sets, clamped.
 *
 * Lux is a *contribution*, not a replacement: a user who has already set
 * shadows keeps their value and Lux adds to it, which is why the two can be
 * edited independently and in any order.
 */
export function mergeAdjustments(base: Adjustments | undefined, extra: Adjustments): Adjustments {
  const keys = new Set([...Object.keys(base ?? {}), ...Object.keys(extra)])
  const out: Adjustments = {}
  for (const key of keys) {
    const k = key as keyof Adjustments
    const sum = (base?.[k] ?? 0) + (extra[k] ?? 0)
    if (sum !== 0) out[k] = clampSigned(sum)
  }
  return out
}

/** The adjustments actually rendered: the user's, plus Lux's contribution. */
export function effectiveAdjustments(
  adjustments: Adjustments | undefined,
  lux: LuxState | undefined,
): Adjustments {
  const contribution = luxAdjustments(lux)
  if (Object.keys(contribution).length === 0) return adjustments ?? {}
  return mergeAdjustments(adjustments, contribution)
}
