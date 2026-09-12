import {
  type Adjustments,
  type LutRef,
  type Perspective,
  type TiltShift,
  type Tinting,
} from '@pictor-sdk/core'

/**
 * Fixture and case matrix for the composed-pipeline device check.
 *
 * Why this exists: `buildColorPipelineFilter` composes up to four Skia image
 * filters (LUT → colour matrix → effects → convolution). Composing
 * `SkImageFilter`s needs a GPU, so the vitest suites — which are pure maths in
 * plain Node — cannot reach it. A real bug lived there undetected: the effects
 * stage chained through Skia's single-child `MakeRuntimeShader`, and *any*
 * combination of a matrix adjustment with an effects one rendered the image
 * completely unfiltered. Every stage worked alone, so nothing looked wrong.
 *
 * This file is fixture data and expectations only — no rendering, no library
 * logic. `screens/PipelineCheck.tsx` drives it.
 */

// ── The fixture image ────────────────────────────────────────────────────────

/**
 * 256 × 320 (4:5, so it fills `POST_PROFILE`'s canvas exactly with no
 * letterboxing — normalized document coordinates then map straight onto the
 * image), in two bands.
 *
 * **Edge band**, the top 20%: pure black left of x = 1/4, pure white right of
 * it. A maximal-contrast vertical edge, and the only thing in the fixture the
 * convolution stage can act on measurably. The wedge's own step boundaries are
 * far too soft for it: the fixture is upscaled ~4× onto the 1080 px document,
 * which turns a 17-level step into a gentle ramp that sharpening moves by only
 * one level — measured, and below any honest threshold. A 255-level step
 * survives the same upscale with plenty of amplitude to spare.
 *
 * **Wedge band**, the remaining 80%: 16 vertical stripes 16 px wide, stripe `i`
 * the grey `round(i × 255 / 15)`. The flat interior of each stripe reads a tone
 * curve directly.
 */
export const FIXTURE_WIDTH = 256
export const FIXTURE_HEIGHT = 320
export const FIXTURE_STEPS = 16
/** Fraction of the height given to the high-contrast edge band. */
export const EDGE_BAND = 0.2

/** The grey level of stripe `i`, 0..255 — what an unfiltered render must show. */
export function fixtureLevel(step: number): number {
  return Math.round((step * 255) / (FIXTURE_STEPS - 1))
}

function crc32(bytes: Uint8Array): number {
  let c = ~0
  for (let i = 0; i < bytes.length; i++) {
    c ^= bytes[i]!
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1))
  }
  return ~c >>> 0
}

function adler32(bytes: Uint8Array): number {
  let a = 1
  let b = 0
  for (let i = 0; i < bytes.length; i++) {
    a = (a + bytes[i]!) % 65521
    b = (b + a) % 65521
  }
  return ((b << 16) | a) >>> 0
}

function u32(v: number): number[] {
  return [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255]
}

function chunk(tag: string, body: number[]): number[] {
  const tagged = [...tag].map((ch) => ch.charCodeAt(0)).concat(body)
  return [...u32(body.length), ...tagged, ...u32(crc32(Uint8Array.from(tagged)))]
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
function toBase64(bytes: number[]): string {
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]!
    const b = bytes[i + 1]
    const c = bytes[i + 2]
    out += B64[a >> 2]! + B64[((a & 3) << 4) | ((b ?? 0) >> 4)]!
    out += b === undefined ? '=' : B64[((b & 15) << 2) | ((c ?? 0) >> 6)]!
    out += c === undefined ? '=' : B64[c & 63]!
  }
  return out
}

/**
 * The fixture as a `data:` PNG URI, built here rather than shipped as an asset
 * so the check needs no gallery, no permissions and no network — and so the
 * bytes are provably the ones documented above.
 *
 * Deflate is emitted as *stored* (uncompressed) blocks: the format allows it,
 * it needs no compressor, and the fixture is small enough that size is
 * irrelevant. Deterministic — same bytes on every run and every device.
 */
export function fixtureDataUri(): string {
  const raw: number[] = []
  for (let y = 0; y < FIXTURE_HEIGHT; y++) {
    raw.push(0) // filter type 0 (None)
    for (let x = 0; x < FIXTURE_WIDTH; x++) {
      const v =
        y < FIXTURE_HEIGHT * EDGE_BAND
          ? x < FIXTURE_WIDTH / 4
            ? 0
            : 255
          : fixtureLevel(Math.min(FIXTURE_STEPS - 1, Math.floor((x * FIXTURE_STEPS) / FIXTURE_WIDTH)))
      raw.push(v, v, v)
    }
  }

  const z: number[] = [0x78, 0x01] // zlib header, no preset dictionary
  const MAX = 65535
  for (let i = 0; i < raw.length; i += MAX) {
    const block = raw.slice(i, i + MAX)
    const last = i + MAX >= raw.length ? 1 : 0
    z.push(last, block.length & 255, block.length >> 8, ~block.length & 255, (~block.length >> 8) & 255)
    z.push(...block)
  }
  z.push(...u32(adler32(Uint8Array.from(raw))))

  const png = [
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ...chunk('IHDR', [...u32(FIXTURE_WIDTH), ...u32(FIXTURE_HEIGHT), 8, 2, 0, 0, 0]),
    ...chunk('IDAT', z),
    ...chunk('IEND', []),
  ]
  return `data:image/png;base64,${toBase64(png)}`
}

// ── Sample points ────────────────────────────────────────────────────────────

/**
 * Where each case is sampled, in normalized document coordinates.
 *
 * The flat points sit at stripe centres — `(step + 0.5) / 16` — chosen across
 * the range so a tone change is visible wherever a stage acts: 2 and 5 in the
 * shadows (where the effects pass's mask reaches), 10 and 13 in the highlights.
 * `y = 0.6` puts them well inside the wedge band, far from either band edge.
 */
export const FLAT_SAMPLES = [2, 5, 10, 13].map((step) => ({
  step,
  label: `step ${step}`,
  x: (step + 0.5) / FIXTURE_STEPS,
  y: 0.6,
  source: fixtureLevel(step),
}))

/**
 * A span of single document pixels straddling the edge band's black|white
 * boundary at x = 1/4, sampled at y = 0.1.
 *
 * A convolution kernel sums to 1, so it leaves flat regions *exactly* alone —
 * which is why the flat samples above cannot see it at all. Sharpening shows up
 * only beside an edge, as overshoot on the light side and undershoot on the
 * dark one.
 *
 * A span rather than one point because the extremum's exact position is not
 * worth predicting: the 256 px fixture is upscaled to the 1080 px document, so
 * even a hard edge arrives as a ~4 px ramp, and the convolution works at 1
 * *document* pixel. The check takes the largest change anywhere in the span,
 * which is robust to that without weakening the claim.
 *
 * Offsets are document pixels at `POST_PROFILE`'s 1080 px width, so the
 * boundary at x = 1/4 sits on document pixel 270.
 */
export const EDGE_DOC_WIDTH = 1080
export const EDGE_SAMPLES = [-6, -5, -4, -3, -2, -1, 0, 1, 2, 3, 4, 5, 6].map((d) => ({
  label: `edge${d >= 0 ? `+${d}` : d}`,
  x: 0.25 + d / EDGE_DOC_WIDTH,
  y: 0.1,
}))

/**
 * The bottom-right corner, where the vignette term is strongest.
 *
 * Worth its own sample for two reasons. Vignette is invisible at the flat
 * points, which sit near the centre — so without this, a case that switched it
 * on would be indistinguishable from one that did not. And it is the *only*
 * part of the chain whose output depends on position: the effects shader reads
 * a `resolution` uniform, so if spatial uniforms were ever expressed in
 * anything but document pixels, preview and export would disagree here and
 * nowhere else.
 */
export const CORNER_SAMPLE = { label: 'corner', x: 0.97, y: 0.97 }

/**
 * All four frame corners, just inside the edge.
 *
 * Sampled for **alpha**, not colour. A geometric correction that failed to
 * cover would leave the document background showing through, and background is
 * transparent — whereas its *colour* would be indistinguishable from the
 * fixture's own black. This is the acceptance criterion for perspective, and
 * the same thing that was measured on the reference implementation.
 */
export const FRAME_CORNERS = [
  { label: 'TL', x: 0.01, y: 0.01 },
  { label: 'TR', x: 0.99, y: 0.01 },
  { label: 'BL', x: 0.01, y: 0.99 },
  { label: 'BR', x: 0.99, y: 0.99 },
]

// ── Cases ────────────────────────────────────────────────────────────────────

/**
 * What a case's flat samples must look like.
 *
 * `unchanged` is not "we did not check" — it is the assertion that a stage
 * which cannot affect a flat region leaves it *exactly* alone, which is how a
 * convolution-only case is told apart from a broken chain.
 *
 * `any` makes no per-sample claim, for a case whose evidence lives elsewhere.
 * A geometric correction warps the wedge, so a stripe centre may legitimately
 * land on the same stripe it started in — measured, on two of four samples.
 * Those cases are characterised by `differsFrom` and `coversFrame` instead,
 * which is where their real content is.
 */
export type FlatExpectation = 'unchanged' | 'brighter' | 'different' | 'any'

export interface PipelineCase {
  id: string
  label: string
  /** Which pipeline stages this case switches on. */
  stages: ReadonlyArray<'lut' | 'matrix' | 'effects' | 'convolution' | 'tiltShift' | 'geometry'>
  adjustments: Adjustments
  tinting?: Tinting
  tiltShift?: TiltShift
  perspective?: Perspective
  /** Straighten in radians, to exercise the unified cover with perspective. */
  straighten?: number
  lut?: LutRef
  flat: FlatExpectation
  /**
   * Which sampled steps `flat` applies to. Defaults to all of them.
   *
   * Needed because a stage can be legitimately confined to part of the range:
   * the effects pass masks its shadow lift with `1 - smoothstep(0, 0.55, luma)`,
   * so it must leave steps 10 and 13 alone. Listing the steps keeps the
   * expectation exact instead of weakening it to "something changed".
   */
  flatSteps?: readonly number[]
  /**
   * Steps this case must leave *exactly* alone.
   *
   * How the split-tone acceptance criterion is asserted: a shadow tint must not
   * reach the highlights, or the reverse. The masks make that exact rather than
   * approximate — `sMask` is 0 above luma 0.55 and `hMask` is 0 below 0.45 — so
   * anything moving here means a tint escaped its end of the range.
   */
  unchangedSteps?: readonly number[]
  /** Every frame corner must be fully opaque — no background exposed. */
  coversFrame?: boolean
  /** Ids whose flat samples this case must NOT match, or it dropped a stage. */
  differsFrom: readonly string[]
  /**
   * An id whose **edge span** this case must not match.
   *
   * The only way to tell two focus geometries apart on this fixture: the flat
   * samples cannot see a blur at all (see the tilt-shift cases below), so
   * `differsFrom` has nothing to work with there.
   */
  edgeDiffersFrom?: string
  /**
   * Preview/export tolerance for this case, overriding {@link SCALE_TOLERANCE}.
   *
   * Only the blur needs it. The tilt-shift *mask* is provably scale-invariant —
   * a unit test holds core's and the shader's versions equal at every scale —
   * but Skia's Gaussian is approximated with box passes whose count depends on
   * sigma, so a blurred pixel at the extreme frame corner reads 5/255 apart
   * between a 0.25x preview and a 1x export. Measured, not assumed.
   */
  scaleTolerance?: number
  /**
   * The case to compare against when checking that a stage did something where
   * flat samples cannot see it — the same case minus this one's edge/corner
   * stage. Named explicitly rather than inferred, so each claim is exact.
   *
   * `edgeBaseline` covers both stages that only show up at an edge: the
   * convolution, whose kernel sums to 1 and so leaves flat regions alone, and
   * the tilt-shift blur, which does the same wherever the image is flat.
   */
  edgeBaseline?: string
  vignetteBaseline?: string
}

/** Steps below the effects pass's shadow mask (`luma < 0.55`). */
const SHADOW_STEPS = [2, 5] as const

/**
 * Every stage alone as a control, then the combinations.
 *
 * The values are deliberately large. This is a composition check, not a taste
 * check: each stage must move the image far enough that a dropped one is
 * unmistakable rather than lost in rounding.
 */
export const PIPELINE_CASES: readonly PipelineCase[] = [
  { id: 'source', label: 'source (control)', stages: [], adjustments: {}, flat: 'unchanged', differsFrom: [] },

  { id: 'matrix', label: 'matrix only', stages: ['matrix'], adjustments: { brightness: 0.4 }, flat: 'brighter', differsFrom: ['source'] },
  { id: 'effects', label: 'effects only', stages: ['effects'], adjustments: { shadows: 0.8 }, flat: 'brighter', flatSteps: SHADOW_STEPS, differsFrom: ['source'] },
  // Flat-invariant by construction — see EDGE_SAMPLE.
  { id: 'convolution', label: 'convolution only', stages: ['convolution'], adjustments: { sharpen: 1 }, flat: 'unchanged', differsFrom: [], edgeBaseline: 'source' },
  // Scoped: the classic LUT used here is near-identity at the extreme highlight
  // (step 13 moves by only ~3/255), which is a property of that LUT rather than
  // of the chain, so asserting it there would be testing someone's colour taste.
  { id: 'lut', label: 'LUT only', stages: ['lut'], adjustments: {}, flat: 'different', flatSteps: [2, 5, 10], differsFrom: ['source'] },

  // The combination that was broken: every flat sample read the raw source.
  { id: 'matrix+effects', label: 'matrix + effects', stages: ['matrix', 'effects'], adjustments: { brightness: 0.4, shadows: 0.8 }, flat: 'brighter', differsFrom: ['source', 'matrix', 'effects'] },
  { id: 'lut+matrix+effects', label: 'LUT + matrix + effects', stages: ['lut', 'matrix', 'effects'], adjustments: { brightness: 0.4, shadows: 0.8 }, flat: 'different', flatSteps: [2, 5, 10], differsFrom: ['source', 'lut', 'matrix+effects'] },
  // Convolution cannot move a flat sample, so this must equal `effects` there
  // and differ from it only at the edge — asserted separately.
  { id: 'effects+convolution', label: 'effects + convolution', stages: ['effects', 'convolution'], adjustments: { shadows: 0.8, sharpen: 1 }, flat: 'brighter', flatSteps: SHADOW_STEPS, differsFrom: ['source'], edgeBaseline: 'effects' },
  // Split toning — its own controls, because each tint must be visible at its
  // end of the range and *invisible* at the other.
  { id: 'tint-shadows', label: 'tint shadows', stages: ['effects'], adjustments: {}, tinting: { shadows: { color: '#1f8a8a', strength: 1 } }, flat: 'different', flatSteps: [2, 5], unchangedSteps: [10, 13], differsFrom: ['source'] },
  { id: 'tint-highlights', label: 'tint highlights', stages: ['effects'], adjustments: {}, tinting: { highlights: { color: '#d99038', strength: 1 } }, flat: 'different', flatSteps: [10, 13], unchangedSteps: [2, 5], differsFrom: ['source', 'tint-shadows'] },
  { id: 'matrix+tint', label: 'matrix + both tints', stages: ['matrix', 'effects'], adjustments: { brightness: 0.4 }, tinting: { shadows: { color: '#1f8a8a', strength: 1 }, highlights: { color: '#d99038', strength: 1 } }, flat: 'different', differsFrom: ['source', 'matrix', 'tint-shadows', 'tint-highlights'] },

  { id: 'full', label: 'full chain', stages: ['lut', 'matrix', 'effects', 'convolution'], adjustments: { brightness: 0.4, shadows: 0.8, sharpen: 1, vignette: 0.5 }, // Not compared against `lut+matrix+effects` at the flat samples: the only
  // things this case adds are convolution and vignette, and neither can move a
  // flat point near the centre. Both are asserted where they do act.
  flat: 'different', flatSteps: [2, 5, 10], differsFrom: ['source', 'lut', 'matrix', 'effects'], edgeBaseline: 'lut+matrix+effects', vignetteBaseline: 'lut+matrix+effects' },
  // Selective focus. Sized so the focus region provably covers the flat
  // samples while the edge band, up at y 0.1, falls outside it — which lets one
  // case assert both halves of the acceptance criterion at once: the focus
  // region is *bit-identical* to the unblurred render, and the blur is real.
  //
  // A blur cannot move a flat sample on this fixture *at all* — and not only
  // inside the focus region. The wedge is a linear ramp in x, and convolving a
  // linear ramp with a symmetric kernel returns the same ramp, so a stripe
  // centre reads identically whether it was blurred or not. Measured: the
  // outer stripes of the linear-band case sit fully outside the band and still
  // came back byte-identical.
  //
  // So the flat samples assert the half of the criterion they *can* see —
  // that the focus region is bit-identical to the unblurred render — and the
  // edge span, which is a step rather than a ramp, carries the rest.
  { id: 'tilt-radial', label: 'tilt shift · radial', stages: ['tiltShift'], adjustments: {}, tiltShift: { mode: 'radial', x: 0.5, y: 0.5, radius: 0.45, feather: 0.05, rotation: 0, blur: 0.02 }, flat: 'unchanged', unchangedSteps: [2, 5, 10, 13], differsFrom: [], edgeBaseline: 'source', scaleTolerance: 8 },
  // A vertical band. Its edge span must differ from the radial case's, which is
  // what shows the mask geometry is really being used rather than any blur.
  { id: 'tilt-linear', label: 'tilt shift · linear band', stages: ['tiltShift'], adjustments: {}, tiltShift: { mode: 'linear', x: 0.5, y: 0.5, radius: 0.2, feather: 0.1, rotation: Math.PI / 2, blur: 0.02 }, flat: 'unchanged', unchangedSteps: [2, 5, 10, 13], differsFrom: [], edgeBaseline: 'source', edgeDiffersFrom: 'tilt-radial', scaleTolerance: 8 },
  // Perspective. The claim that matters is the cover one, asserted at the frame
  // corners in alpha; the flat samples only confirm the geometry moved at all.
  // Straighten is included in one case because the whole point of the unified
  // cover is that the family is corrected once rather than zoom-by-zoom.
  { id: 'persp-v', label: 'perspective · vertical', stages: ['geometry'], adjustments: {}, perspective: { vertical: 1, horizontal: 0 }, flat: 'any', differsFrom: ['source'], coversFrame: true, scaleTolerance: 12 },
  { id: 'persp-h', label: 'perspective · horizontal', stages: ['geometry'], adjustments: {}, perspective: { vertical: 0, horizontal: -1 }, flat: 'any', differsFrom: ['source', 'persp-v'], coversFrame: true, scaleTolerance: 12 },
  { id: 'persp+straighten', label: 'perspective + straighten', stages: ['geometry'], adjustments: {}, perspective: { vertical: 1, horizontal: 1 }, straighten: 0.15, flat: 'any', differsFrom: ['source', 'persp-v', 'persp-h'], coversFrame: true, scaleTolerance: 12 },
] as const

/** A sample has moved if it differs by more than this. Well above resampling noise. */
export const CHANGE_THRESHOLD = 4
/** Preview and export must agree within this at a flat sample. */
export const SCALE_TOLERANCE = 3
