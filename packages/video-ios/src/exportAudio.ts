import {
  compileAudioMixProgram,
  gainAt,
  type AudioMixSpan,
  type ExportSourceContext,
  type MediaSource,
  type VideoProject,
} from '@pictor-sdk/video-core'

/** One span of added sound, placed and levelled. @experimental */
export interface IosAudioSpan {
  /** Which parallel track it goes in. Two sounds that overlap cannot share one. */
  lane: number
  uri: string
  startUs: number
  endUs: number
  sourceInUs: number
  sourceOutUs: number
  /**
   * The volume curve, as **absolute** volumes in strictly increasing order.
   *
   * Not the program's ramps. Those are relative factors that are multiplied
   * together where they overlap — `gainAt` says so — and the project's own gain
   * multiplies them again. AVFoundation wants absolute volumes, and it wants
   * them non-overlapping and ordered: a `setVolume:atTime:` landing on the same
   * instant a ramp starts makes the whole parameter set invalid, and the mix is
   * then ignored in silence. A music track came out at exactly its source level,
   * with neither its 0.5 gain nor its half-second fade, and nothing reported
   * anything.
   */
  envelope: { fromUs: number; toUs: number; fromGain: number; toGain: number }[]
}

/**
 * Where the project's **added** sound goes — music, voice-over, effects.
 *
 * ## Why this is not every sound
 *
 * A clip's own audio is inserted beside its video, in the same loop, from the
 * same `AVURLAsset`, and re-timed by the same `scaleTimeRange` call. That is
 * not a stylistic choice: moving those inserts into a pass of their own — with
 * source windows and timeline positions verified identical, span by span —
 * made every one of them fail with a bare "the operation could not be
 * completed", and the export then wrote a silent film and called it a success.
 * The numbers were never the difference, so the arrangement is kept.
 *
 * What is shared is the part that decides *what should happen*:
 * {@link compileAudioMixProgram} places every span, applies the project's gain
 * and turns fades into ramps, in timeline time. This reads the added items out
 * of that program rather than re-deriving them, so a fade's shape is Pictor's
 * answer and not this package's.
 *
 * Clip spans are filtered out here, by the project's own clip ids — the
 * compiler deliberately does not tag a span as one or the other, because those
 * are project concepts a backend has no business interpreting.
 *
 * @experimental
 */
export function musicSpansFor(
  project: VideoProject,
  resolveSource: (source: MediaSource, context: ExportSourceContext) => string | null,
  problems?: string[],
): IosAudioSpan[] {
  const clipIds = new Set(project.clips.map((clip) => clip.id))
  const program = compileAudioMixProgram(project)
  const placed: IosAudioSpan[] = []
  /*
    Lane packing here rather than in Objective-C.

    It is ordinary arithmetic — first lane whose last sound has finished — and
    doing it in TypeScript means it can be tested without a device, which the
    native side cannot be. Native then creates exactly this many tracks up
    front, before any insert, which is the arrangement clip audio needs too.
  */
  const laneEnds: number[] = []

  for (const span of program.spans) {
    if (clipIds.has(span.id)) continue
    if (span.silent || span.source == null) continue
    const uri = resolveSource(span.source, { kind: 'audio', audioId: span.id })
    if (uri == null) {
      problems?.push(`audio ${span.id}: the host could not resolve its source`)
      continue
    }
    let lane = laneEnds.findIndex((end) => end <= span.startUs)
    if (lane < 0) {
      lane = laneEnds.length
      laneEnds.push(0)
    }
    laneEnds[lane] = span.endUs
    placed.push({
      lane,
      uri,
      startUs: span.startUs,
      endUs: span.endUs,
      sourceInUs: span.sourceInUs,
      sourceOutUs: span.sourceOutUs,
      // Deliberately no separate `gain`: the envelope already carries it, and a
      // field native could apply a second time is a trap rather than a comfort.
      envelope: envelopeOf(span),
    })
  }
  return placed
}

/**
 * How loud this span is over its life, in absolute volumes.
 *
 * The shape is {@link gainAt}'s and not this function's: it is sampled, never
 * re-derived. That matters because overlapping ramps *multiply*, so a fade
 * running under a de-click is a curve rather than a line and no rearrangement
 * of the program's ramps would reproduce it.
 *
 * Breakpoints are the ramp edges, where the set of active ramps changes. Across
 * an interval with at most one ramp active the curve is linear and two samples
 * are exact; where two or more overlap it is not, so those intervals are
 * subdivided finely enough that the straight lines between samples are within a
 * level nobody can hear.
 */
function envelopeOf(span: AudioMixSpan): IosAudioSpan['envelope'] {
  /*
    `gainAt` already carries the project's gain — it starts from `span.gain` and
    multiplies the ramps into it. Multiplying by `span.gain` again here made a
    0.4 track come out at 0.16, which is the kind of mistake that reads as
    "the fade is wrong" rather than "the gain is applied twice".

    The closing sample is taken one microsecond *inside* the span, because the
    span is half-open and `gainAt` answers 0 at `endUs` exactly. Sampling the
    boundary itself would fade out any sound whose last ramp is not already a
    fade to nothing.
  */
  const at = (timeUs: number) => gainAt(span, Math.min(timeUs, span.endUs - 1))
  if (span.ramps.length === 0) {
    return [{ fromUs: span.startUs, toUs: span.endUs, fromGain: at(span.startUs), toGain: at(span.startUs) }]
  }

  const edges = new Set<number>([span.startUs, span.endUs])
  for (const ramp of span.ramps) {
    if (ramp.fromUs > span.startUs && ramp.fromUs < span.endUs) edges.add(ramp.fromUs)
    if (ramp.toUs > span.startUs && ramp.toUs < span.endUs) edges.add(ramp.toUs)
  }
  const ordered = [...edges].sort((a, b) => a - b)

  const STEP_US = 20_000
  const points: number[] = []
  for (let i = 0; i < ordered.length - 1; i += 1) {
    const from = ordered[i]!
    const to = ordered[i + 1]!
    points.push(from)
    const overlapping = span.ramps.filter(
      (ramp) => ramp.fromUs < to && ramp.toUs > from && ramp.toUs > ramp.fromUs,
    ).length
    if (overlapping > 1) {
      for (let t = from + STEP_US; t < to; t += STEP_US) points.push(t)
    }
  }
  points.push(span.endUs)

  const envelope: IosAudioSpan['envelope'] = []
  for (let i = 0; i < points.length - 1; i += 1) {
    const from = points[i]!
    const to = points[i + 1]!
    if (to <= from) continue
    envelope.push({ fromUs: from, toUs: to, fromGain: at(from), toGain: at(to) })
  }
  return envelope
}

/** How many parallel tracks {@link musicSpansFor} needs. @experimental */
export function laneCountOf(spans: readonly IosAudioSpan[]): number {
  let lanes = 0
  for (const span of spans) lanes = Math.max(lanes, span.lane + 1)
  return lanes
}
