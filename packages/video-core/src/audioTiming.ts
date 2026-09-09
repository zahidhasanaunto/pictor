import { MIN_CLIP_MICROS } from './timeline'
import { MAX_TIMELINE_MICROS, type Micros } from './time'

/**
 * Retiming a sound: move, trim either edge, fade, set volume.
 *
 * The sibling of `overlayTiming.ts`, and deliberately not the same file: an
 * overlay owns a `start` and a `duration` and nothing else, while a sound owns
 * a **window into a source**. Its timeline length is `sourceOut - sourceIn`,
 * which means trimming cannot be expressed as "change the duration" and the
 * bounds are the source's, not the timeline's.
 *
 * ## Trimming the start moves two things
 *
 * Dragging a sound's left edge later has to advance `start` *and* `sourceIn` by
 * the same amount. Advancing only `start` would slide the same audio later —
 * that is a move, not a trim — and advancing only `sourceIn` would leave a gap
 * where the sound used to begin. The audible content stays where it is on the
 * timeline and the edge moves across it, which is what trimming means
 * everywhere else in the editor.
 *
 * ## Nothing here decides gain
 *
 * `compileAudioMixProgram` is the only definition of what a fade or a volume
 * *does*; these functions only settle what values the document may hold. A
 * second implementation of the ramp arithmetic is exactly the drift this
 * separation exists to prevent — see `gainAt`.
 *
 * @experimental
 */

/** A sound's placement, as the document stores it. @experimental */
export interface AudioSpan {
  start: Micros
  sourceIn: Micros
  sourceOut: Micros
}

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v)

/** How long a span occupies the timeline. @experimental */
export function audioSpanLength(span: AudioSpan): Micros {
  'worklet'
  return Math.max(0, span.sourceOut - span.sourceIn) as Micros
}

/**
 * Where a move lands, with its window intact.
 *
 * A sound dragged to the start of the project keeps its length; it does not
 * become shorter because it ran out of room. Trading length for position would
 * be a retime that silently edited content.
 *
 * @experimental
 */
export function moveAudioSpan(span: AudioSpan, toStartUs: number): AudioSpan {
  'worklet'
  if (!Number.isFinite(toStartUs)) return span
  const length = audioSpanLength(span)
  const latest = Math.max(0, MAX_TIMELINE_MICROS - length)
  return { ...span, start: Math.round(clamp(toStartUs, 0, latest)) as Micros }
}

/**
 * Trimming the start edge: the audible content stays put.
 *
 * Both floors are real and neither can be dropped. `sourceIn` cannot go below
 * zero — there is no audio before the beginning of the file — and the window
 * cannot close past {@link MIN_CLIP_MICROS}. At the left-hand limit the binding
 * constraint is the source; at the right-hand limit it is the minimum length.
 *
 * @experimental
 */
export function trimAudioStart(span: AudioSpan, toStartUs: number): AudioSpan {
  'worklet'
  if (!Number.isFinite(toStartUs)) return span
  // How far the edge may travel left before running out of source.
  const earliest = span.start - span.sourceIn
  // How far right before the window is too short to be a sound.
  const latest = span.start + (audioSpanLength(span) - MIN_CLIP_MICROS)
  const start = Math.round(clamp(toStartUs, Math.max(0, earliest), Math.max(0, latest)))
  const delta = start - span.start
  return {
    start: start as Micros,
    // The same delta, so the audio under the edge does not move.
    sourceIn: (span.sourceIn + delta) as Micros,
    sourceOut: span.sourceOut,
  }
}

/**
 * Trimming the end edge: the start stays put.
 *
 * Bounded by the source's own length, which the caller supplies because the
 * span does not carry it. A sound cannot be extended past the end of its file,
 * and a trim that silently stopped at some other limit would look like the drag
 * had missed.
 *
 * @experimental
 */
export function trimAudioEnd(
  span: AudioSpan,
  toEndUs: number,
  sourceDurationUs: Micros,
): AudioSpan {
  'worklet'
  if (!Number.isFinite(toEndUs)) return span
  const floor = span.start + MIN_CLIP_MICROS
  const ceiling = span.start + (sourceDurationUs - span.sourceIn)
  const end = Math.round(clamp(toEndUs, floor, Math.max(floor, ceiling)))
  return { ...span, sourceOut: (span.sourceIn + (end - span.start)) as Micros }
}

/** Whether two spans describe the same placement. @experimental */
export function sameAudioSpan(a: AudioSpan, b: AudioSpan): boolean {
  'worklet'
  return a.start === b.start && a.sourceIn === b.sourceIn && a.sourceOut === b.sourceOut
}

/**
 * Volume, as the document may hold it.
 *
 * `0` is silent and `1` is unchanged. What that multiplies is
 * `compileAudioMixProgram`'s business; this only refuses values a document
 * cannot mean.
 *
 * @experimental
 */
export function clampAudioGain(gain: number): number {
  'worklet'
  if (!Number.isFinite(gain)) return 1
  return clamp(gain, 0, 1)
}

/** Volume as a whole percentage, for a control that shows one. @experimental */
export function audioGainToPercent(gain: number): number {
  'worklet'
  return Math.round(clampAudioGain(gain) * 100)
}

/** A percentage back to gain. @experimental */
export function audioPercentToGain(percent: number): number {
  'worklet'
  if (!Number.isFinite(percent)) return 1
  return clamp(Math.round(percent), 0, 100) / 100
}

/**
 * Fades the document may hold, given how long the sound is.
 *
 * Two rules, and the second is the one that is easy to miss. Each fade is at
 * most the whole sound — which is what `compileAudioMixProgram` already
 * enforces when it builds ramps — and **together** they are at most the whole
 * sound too. Two fades that overlap multiply, so a one-second sound with a
 * one-second fade in and a one-second fade out never reaches full volume at
 * all: it is audible only as a dip. The mix would render that faithfully; it is
 * simply not something a person can have meant to ask for, and the place to
 * refuse it is where the value is chosen.
 *
 * The longer fade yields, because the shorter one is the more likely to be the
 * deliberate edit.
 *
 * @experimental
 */
export function clampAudioFades(
  fadeInUs: number,
  fadeOutUs: number,
  lengthUs: Micros,
): { fadeIn: Micros; fadeOut: Micros } {
  'worklet'
  const length = Math.max(0, lengthUs)
  let fadeIn = Number.isFinite(fadeInUs) ? clamp(Math.round(fadeInUs), 0, length) : 0
  let fadeOut = Number.isFinite(fadeOutUs) ? clamp(Math.round(fadeOutUs), 0, length) : 0
  const over = fadeIn + fadeOut - length
  if (over > 0) {
    if (fadeIn >= fadeOut) fadeIn -= over
    else fadeOut -= over
  }
  return { fadeIn: Math.max(0, fadeIn) as Micros, fadeOut: Math.max(0, fadeOut) as Micros }
}

/**
 * The span a gesture should commit, or `null` for nothing worth saying.
 *
 * Three cases come back `null` and all three matter: a drag that never moved, a
 * drag that returned to where it started, and a drag that spent its whole
 * length against a clamp. The reducer would ignore each of them anyway — it
 * returns the same project reference for a no-op — but "the reducer will ignore
 * it" is a weaker guarantee than not saying it, and an Undo stack that fills
 * with entries that change nothing is the visible cost.
 *
 * @experimental
 */
export function commitAudioSpan(input: { anchor: AudioSpan; draft: AudioSpan }): AudioSpan | null {
  return sameAudioSpan(input.anchor, input.draft) ? null : input.draft
}
