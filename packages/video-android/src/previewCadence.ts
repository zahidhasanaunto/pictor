import { resampleClip, type ResampleRequest } from '@pictor/video-core'
import type { SubmissionRecord } from './submissionScoring'

/**
 * Did the preview show the right frame at each output instant?
 *
 * ## The oracle this replaces
 *
 * The first version counted *source* frames and expected every one to appear.
 * That reported a 2x clip — 6 seconds of source occupying 3 seconds — as
 * delivering 98 of 180 frames with 58 missed intervals. The 180 was wrong: a
 * preview has its own output rate, and at 30 fps three seconds of timeline has
 * about 90 output instants, at each of which the resampling rule *skips* every
 * second source frame by design. Requiring all 180 asked the preview to run at
 * 60 fps and then scored it for refusing.
 *
 * So the oracle is the shared rule itself. `resampleClip` already decides which
 * source frame belongs at each output instant, at a stated target rate, and it
 * is the same function the exporter's contract is written against. Using it
 * here means the preview and the export cannot disagree about what "correct"
 * means.
 *
 * ## What is checked
 *
 * At each expected output instant, whether the picture on screen is the frame
 * the rule names. Not whether every source frame appeared — above 1x most of
 * them must not.
 *
 * @experimental
 */

/** One clip, as the playlist compiled it. @experimental */
export interface CadenceClip {
  name: string
  /** Where the window sits on the project timeline. */
  timelineStartUs: number
  timelineEndUs: number
  /** Clipping bounds in source time. */
  sourceStartUs: number
  sourceEndUs: number
  speed: number
  sourceFps: number
}

/** @experimental */
export interface CadenceResult {
  clip: string
  /** Output instants the rule names for the whole clip. */
  nominalInstants: number
  /** Output instants the rule expects across the span actually covered. */
  expectedInstants: number
  /**
   * Instants before the first submission, and after the last.
   *
   * Named rather than absorbed. Scoring a clip over its nominal length would
   * count every instant a run never reached as a missed deadline; excluding
   * them silently would let a picture that arrived late or stopped early
   * disappear from coverage instead. They are excluded from the identity check
   * and reported here, and `leadingExcluded` in particular is the interval
   * where the previous clip was still on screen — which is the seam, and is
   * scored by the submission metric rather than by this one.
   */
  leadingExcluded: number
  trailingExcluded: number
  /** Instants where some frame was on screen. */
  coveredInstants: number
  /**
   * Instants showing a different source frame from the one the rule names.
   *
   * The real failure: a missed deadline is the picture being wrong at a moment
   * somebody was looking, not a source frame going unused.
   */
  wrongFrameInstants: number
  /** Instants with no frame at all — the picture had not caught up. */
  uncoveredInstants: number
  /** Unique pictures submitted inside the span. */
  submittedUnique: number
  /**
   * Source frames the rule says to skip.
   *
   * Above 1x this is most of them and is correct. Reported so a count of
   * "missing" frames cannot be read as loss.
   */
  ruleSkippedSourceFrames: number
  /** The interval between output instants, from the declared preview rate. */
  outputIntervalUs: number
  medianHoldUs: number
  maxHoldUs: number
  /**
   * How long one picture should stay up, from the rule.
   *
   * At 2x a new source frame is due at every output instant; at 0.5x the rule
   * repeats each one, so a hold of two instants is correct rather than a stall.
   */
  expectedHoldUs: number
  /**
   * Pictures held past their turn.
   *
   * Counted from the holds rather than from the covered span, because a stall
   * at the end of a run produces no further submissions and would otherwise
   * simply shorten the span it was scored over.
   */
  missedDeadlines: number
  pass: boolean
}

/**
 * The preview's own output rate.
 *
 * Stated rather than inferred from what arrived: an oracle that takes its
 * expectation from the measurement cannot fail.
 *
 * @experimental
 */
export const PREVIEW_OUTPUT_FPS = 30

/**
 * Which source frame was on screen at `projectUs`, from what was submitted.
 *
 * The last submission at or before the instant — the same "last one at or
 * before" rule `resampleClip` samples the source with, because a nearest-match
 * would credit a frame that had not been shown yet.
 */
function displayedAt(
  submissions: readonly SubmissionRecord[],
  projectUs: number,
): SubmissionRecord | null {
  let best: SubmissionRecord | null = null
  for (const s of submissions) {
    if (s.ptsUs <= projectUs && (best === null || s.ptsUs > best.ptsUs)) best = s
  }
  return best
}

/** @experimental */
export function checkCadence(
  clip: CadenceClip,
  submissions: readonly SubmissionRecord[],
  outputFps = PREVIEW_OUTPUT_FPS,
): CadenceResult {
  const request: ResampleRequest = {
    sourceStartUs: clip.sourceStartUs as never,
    sourceEndUs: clip.sourceEndUs as never,
    speed: clip.speed,
    sourceFps: clip.sourceFps,
    targetFps: outputFps,
  }
  const plan = resampleClip(request)
  const outputIntervalUs = Math.round(1_000_000 / outputFps)

  const inClip = submissions
    .filter((s) => s.ptsUs >= clip.timelineStartUs && s.ptsUs < clip.timelineEndUs)
    .sort((a, b) => a.ptsUs - b.ptsUs)
  const unique = new Set(inClip.map((s) => s.ptsUs))

  /*
    Scored across the span actually covered, not the clip's nominal length.

    A run that stopped early, or a seek that landed mid-clip, would otherwise
    report every instant it never reached as a missed deadline.
  */
  const first = inClip.length > 0 ? inClip[0]!.ptsUs : 0
  const last = inClip.length > 0 ? inClip[inClip.length - 1]!.ptsUs : 0

  let expectedInstants = 0
  let leadingExcluded = 0
  let trailingExcluded = 0
  let covered = 0
  let wrong = 0
  for (const frame of plan.frames) {
    const projectUs = clip.timelineStartUs + Number(frame.outputPtsUs)
    if (inClip.length === 0) continue
    if (projectUs < first) {
      leadingExcluded += 1
      continue
    }
    if (projectUs > last) {
      trailingExcluded += 1
      continue
    }
    expectedInstants += 1
    const shown = displayedAt(inClip, projectUs)
    if (shown === null) continue
    covered += 1
    /*
      Identity by source frame, not by timestamp.

      The submitted PTS is project time and the rule names a source frame, so
      the comparison maps the shown picture back through the same speed the
      compiler applied. A tolerance of one source frame absorbs the rounding
      between the two directions.
    */
    const shownSourceUs = clip.sourceStartUs + (shown.ptsUs - clip.timelineStartUs) * clip.speed
    const shownIndex = Math.floor((shownSourceUs * clip.sourceFps) / 1_000_000)
    if (Math.abs(shownIndex - frame.sourceFrameIndex) > 1) wrong += 1
  }

  const stamps = [...unique].sort((a, b) => a - b)
  const holds: number[] = []
  for (let i = 1; i < stamps.length; i += 1) holds.push(stamps[i]! - stamps[i - 1]!)
  const repeats = Math.max(1, Math.round(1 / clip.speed))
  const expectedHoldUs = outputIntervalUs * repeats
  const missedDeadlines = holds.filter((h) => h > expectedHoldUs * 1.5).length
  holds.sort((a, b) => a - b)

  return {
    clip: clip.name,
    nominalInstants: plan.frames.length,
    leadingExcluded,
    trailingExcluded,
    expectedInstants,
    coveredInstants: covered,
    wrongFrameInstants: wrong,
    uncoveredInstants: expectedInstants - covered,
    submittedUnique: unique.size,
    ruleSkippedSourceFrames: plan.droppedSourceFrameCount,
    outputIntervalUs,
    medianHoldUs: holds.length > 0 ? holds[Math.floor(holds.length / 2)]! : 0,
    maxHoldUs: holds.length > 0 ? holds[holds.length - 1]! : 0,
    expectedHoldUs,
    missedDeadlines,
    // Every expected instant covered, by the frame the shared rule names, and
    // no picture held past its turn.
    pass:
      expectedInstants > 0 &&
      wrong === 0 &&
      covered === expectedInstants &&
      missedDeadlines === 0,
  }
}
