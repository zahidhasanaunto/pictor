import { audioDuration, layout, projectDuration } from './timeline'
import type { Micros } from './time'
import type { MediaSource, VideoProject } from './types'

/**
 * The whole timeline's audio, compiled to one portable plan.
 *
 * The same argument as the video scene program: a backend that understood
 * `AudioItem`, `kind`, `durationPolicy` or "what a muted clip means" would be a
 * second interpreter of the project, free to disagree with this one. So all of
 * that is settled here and what crosses is source windows, placements and gain
 * envelopes — numbers a mixer can execute without knowing what a project is.
 *
 * ## Gain, defined once
 *
 * A source sample is multiplied by **linear amplitude gain**, then by a **linear
 * ramp** for any fade covering that instant. Not decibels, not equal-power: one
 * definition, stated here, so preview and export cannot each pick a reasonable
 * one and differ.
 *
 * Fades are clamped to the item's own audible span — a two-second fade on a
 * one-second sound is a one-second fade, not a ramp that never reaches full.
 * When a fade-in and a fade-out overlap, **both apply**: their ramps multiply.
 * A short item with long fades therefore never reaches full amplitude, which is
 * what "fade in and out" means when there is no room for both.
 *
 * ## Mixing, defined once
 *
 * Contributions are **summed as floats and then saturated to `[-1, 1]`**. No
 * automatic normalisation, no limiter, no ducking: stacking loud tracks *can*
 * clip, and that is a property of the definition rather than an accident. Making
 * it quieter automatically would mean the same project sounded different for
 * reasons the document does not record.
 *
 * `kind` — music, voice, effect — is **not read**. Those labels are
 * organisational until ducking is explicitly designed; inferring behaviour from
 * them here would be designing it by accident.
 *
 * @experimental
 */

/** The plan schema this build produces and accepts. @experimental */
export const VIDEO_AUDIO_MIX_VERSION = 1

/**
 * How long a non-silent span ramps from and to zero at its own edges.
 *
 * Butt-splicing two unrelated sources produces a discontinuity, and a
 * discontinuity is a click. Measured on a mixed export before this existed: a
 * step of 0.324 between adjacent samples at a speed-change seam, where the
 * signal itself could produce at most 0.026.
 *
 * Five milliseconds is short enough to be inaudible as a fade and long enough to
 * bound the step: a full-scale ramp over 5 ms at 48 kHz steps by 1/240 per
 * sample, so any seam step above roughly that plus the signal's own slope is a
 * splice that survived the ramp.
 *
 * @experimental
 */
export const AUDIO_DECLICK_US = 5_000

/** How mixed contributions are combined. @experimental */
export const AUDIO_MIX_RULE = 'sum-then-saturate' as const

/** One linear ramp, in timeline microseconds. @experimental */
export interface AudioGainRamp {
  /** Where the ramp starts, in timeline time. */
  fromUs: Micros
  /** Where it ends. Equal to `fromUs` means no ramp. */
  toUs: Micros
  /** Multiplier at `fromUs`. */
  fromGain: number
  /** Multiplier at `toUs`. */
  toGain: number
}

/** One contribution to the mix. @experimental */
export interface AudioMixSpan {
  /**
   * Which item or clip this came from, so a failure can name it.
   *
   * Not tagged with *which* of the two, deliberately: this program crosses to a
   * backend, and "clip" and "audio item" are project concepts a backend has no
   * business interpreting. An adapter that needs the distinction has the project
   * and can look the id up — see the Media3 exporter's `contextFor`.
   */
  id: string
  /**
   * The opaque descriptor, for the host's resolver.
   *
   * `null` for a span that is silent by construction — a muted clip, or one
   * whose source has no audio. A silent span is still a span: it occupies its
   * place so everything after it keeps the position the compiler gave it.
   */
  source: MediaSource | null
  /** Where it starts on the timeline. */
  startUs: Micros
  /** Where it ends. Half-open, so an item ending here does not overlap the next. */
  endUs: Micros
  /** The window taken from the source. Zero-length when silent. */
  sourceInUs: Micros
  sourceOutUs: Micros
  /** Playback rate applied to the source. 1 for audio items. */
  speed: number
  /** Linear amplitude, before ramps. */
  gain: number
  /** Ramps covering part of this span. Multiplied together where they overlap. */
  ramps: AudioGainRamp[]
  /** `true` when this span contributes nothing but occupies its place. */
  silent: boolean
}

/** @experimental */
export interface AudioMixProgram {
  version: number
  rule: typeof AUDIO_MIX_RULE
  /** The timeline this mix fills. Nothing is placed beyond it. */
  durationUs: Micros
  spans: AudioMixSpan[]
}

/**
 * Multiply the ramps covering `timeUs` into a single factor.
 *
 * Exported because it is the definition: a backend implements exactly this, and
 * a test can check the backend against it rather than against prose.
 *
 * @experimental
 */
export function gainAt(span: AudioMixSpan, timeUs: Micros): number {
  if (timeUs < span.startUs || timeUs >= span.endUs) return 0
  let factor = span.gain
  for (let i = 0; i < span.ramps.length; i += 1) {
    const ramp = span.ramps[i]!
    if (timeUs <= ramp.fromUs) {
      factor *= ramp.fromGain
      continue
    }
    if (timeUs >= ramp.toUs) {
      factor *= ramp.toGain
      continue
    }
    const t = (timeUs - ramp.fromUs) / (ramp.toUs - ramp.fromUs)
    factor *= ramp.fromGain + (ramp.toGain - ramp.fromGain) * t
  }
  return factor
}

/**
 * Compile a project's audio into one plan.
 *
 * Pure: no clock, no device, no decoder. Covers clip-source audio, the silent
 * spans a muted or audio-less clip leaves behind, and every project audio item,
 * in one document — because a backend given two documents would have to decide
 * how they relate, and that decision belongs here.
 *
 * @experimental
 */
export function compileAudioMixProgram(project: VideoProject): AudioMixProgram {
  const durationUs = projectDuration(project)
  const spans: AudioMixSpan[] = []

  /*
    Clip audio first, in timeline order.

    `layout` already decided where each clip sits and how long it occupies, so
    this reads placements rather than re-deriving them from trims and speeds.
  */
  for (const placement of layout(project)) {
    const clip = placement.clip
    const silent = clip.kind !== 'video' || clip.muted === true || clip.metadata.hasAudio === false
    const startUs = Math.max(0, Math.min(durationUs, placement.start))
    const endUs = Math.max(startUs, Math.min(durationUs, placement.end))
    if (endUs <= startUs) continue
    spans.push({
      id: clip.id,
      source: silent ? null : clip.source,
      startUs,
      endUs,
      sourceInUs: silent ? 0 : clip.sourceIn,
      sourceOutUs: silent ? 0 : clip.sourceOut,
      speed: clip.speed,
      // Clip audio has no gain control yet; the field exists so a backend never
      // has to ask whether one applies.
      gain: 1,
      ramps: silent ? [] : declickRamps(startUs, endUs),
      silent,
    })
  }

  for (const item of project.audio) {
    const naturalEnd = item.start + audioDuration(item)
    /*
      Clipped to the timeline, at both ends.

      An item may begin before zero or run past the end — a song dropped in and
      nudged left, or one longer than the cut under the `sequence` policy. The
      backend must not have to decide what "past the end" means, so it never
      sees one.
    */
    const startUs = Math.max(0, Math.min(durationUs, item.start))
    const endUs = Math.max(startUs, Math.min(durationUs, naturalEnd))
    if (endUs <= startUs) continue

    // The source offset moves with the clipped start, so trimming the front of
    // an item plays the part that was actually under the timeline.
    const lead = startUs - item.start
    const sourceInUs = item.sourceIn + Math.max(0, lead)
    const sourceOutUs = sourceInUs + (endUs - startUs)

    const gain = Number.isFinite(item.gain) ? Math.max(0, Math.min(1, item.gain)) : 1
    const audible = endUs - startUs
    const ramps: AudioGainRamp[] = []
    /*
      Fades are clamped to what is audible.

      A two-second fade on a one-second sound is a one-second fade. Left
      unclamped it would be a ramp that never reaches full, which is a different
      sound from the one the document describes, and the clamp has to happen
      before the item is trimmed to the timeline or the ramp would outlive its
      own span.
    */
    const fadeIn = Math.max(0, Math.min(audible, item.fadeIn ?? 0))
    if (fadeIn > 0) {
      ramps.push({ fromUs: startUs, toUs: startUs + fadeIn, fromGain: 0, toGain: 1 })
    }
    const fadeOut = Math.max(0, Math.min(audible, item.fadeOut ?? 0))
    if (fadeOut > 0) {
      ramps.push({ fromUs: endUs - fadeOut, toUs: endUs, fromGain: 1, toGain: 0 })
    }

    ramps.push(...declickRamps(startUs, endUs))

    spans.push({
      id: item.id,
      source: item.source,
      startUs,
      endUs,
      sourceInUs,
      sourceOutUs,
      speed: 1,
      gain,
      ramps,
      silent: false,
    })
  }

  return { version: VIDEO_AUDIO_MIX_VERSION, rule: AUDIO_MIX_RULE, durationUs, spans }
}

/**
 * The two ramps that keep a span's own edges from clicking.
 *
 * Only its *own* edges: a music bed laid across several clips is one span, so it
 * runs through the seams underneath it untouched. Ramping there would put a dip
 * in continuous music every time the video cut, which is a worse artefact than
 * the one being removed.
 *
 * On a span too short for both, each ramp takes half, so they meet at the middle
 * instead of overlapping. Overlapping ramps would multiply into a span that
 * never reaches its own gain -- quieter for a reason the document does not
 * record.
 */
function declickRamps(startUs: Micros, endUs: Micros): AudioGainRamp[] {
  const half = Math.min(AUDIO_DECLICK_US, Math.floor((endUs - startUs) / 2))
  if (half <= 0) return []
  return [
    { fromUs: startUs, toUs: startUs + half, fromGain: 0, toGain: 1 },
    { fromUs: endUs - half, toUs: endUs, fromGain: 1, toGain: 0 },
  ]
}

/** What is wrong with a plan, or an empty list. @experimental */
export function validateAudioMixProgram(program: AudioMixProgram): string[] {
  const problems: string[] = []
  if (program.version !== VIDEO_AUDIO_MIX_VERSION) {
    problems.push(`version ${program.version} is not ${VIDEO_AUDIO_MIX_VERSION}`)
  }
  if (program.rule !== AUDIO_MIX_RULE) problems.push(`unknown mix rule '${program.rule}'`)
  if (!(program.durationUs >= 0)) problems.push('durationUs is not a non-negative number')
  for (let i = 0; i < program.spans.length; i += 1) {
    const span = program.spans[i]!
    if (!(span.endUs > span.startUs)) problems.push(`span ${i} ('${span.id}') is empty or inverted`)
    if (span.startUs < 0) problems.push(`span ${i} ('${span.id}') starts before zero`)
    if (span.endUs > program.durationUs) {
      problems.push(`span ${i} ('${span.id}') ends past the timeline`)
    }
    if (!(span.gain >= 0 && span.gain <= 1)) problems.push(`span ${i} ('${span.id}') gain is outside [0, 1]`)
    for (const ramp of span.ramps) {
      if (ramp.toUs < ramp.fromUs) problems.push(`span ${i} ('${span.id}') has an inverted ramp`)
      if (ramp.fromUs < span.startUs || ramp.toUs > span.endUs) {
        problems.push(`span ${i} ('${span.id}') has a ramp outside its own span`)
      }
    }
  }
  return problems
}
