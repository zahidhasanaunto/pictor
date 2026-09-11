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
  /** Whether the acquired-identity evidence was usable at all. */
  identity: CadenceIdentity
  /**
   * Every instant whose picture was not the one the rule names.
   *
   * Including the boundary instants the scored span excludes: those are the
   * seam, and leaving them out of the identity check is how a wrong picture at
   * a clip change disappears from both metrics at once.
   */
  wrong: WrongInstant[]
  pass: boolean
}

/** Why an instant showed the wrong picture. @experimental */
export type WrongInstantCause =
  /**
   * The texture did not hold the frame its metadata claimed.
   *
   * The pairing was wrong before the ring ever saw it, so no amount of
   * promotion ordering would have helped.
   */
  | 'wrong-acquisition'
  /** The right frame was acquired, and a different one was on screen. */
  | 'wrong-promotion'
  /** The right frame, submitted after the instant it belonged to. */
  | 'late-delivery'
  /** No submission covered the instant at all. */
  | 'uncovered'

/** @experimental */
export interface WrongInstant {
  projectUs: number
  /** From the shared rule: the source frame that belongs at this instant. */
  expectedSourceFrame: number
  expectedSourcePtsUs: number
  /** What was on screen, mapped back through the same speed. */
  shownSourceFrame: number
  shownPtsUs: number
  /** What the texture said it held when that frame was acquired. */
  acquiredTexturePtsUs: number
  slot: number
  frameId: number
  submittedNs: number
  cause: WrongInstantCause
  /** True when the instant lies outside the scored span. */
  boundary: boolean
}

/** @experimental */
export interface CadenceIdentity {
  /**
   * Whether the texture timestamp could be compared against media time.
   *
   * False on this device, where it is a system-clock value. A wrong acquisition
   * then cannot be distinguished from a wrong promotion, and the causes say
   * `wrong-promotion` because that is all the evidence supports.
   */
  textureInMediaTime: boolean
  medianTextureSkewUs: number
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

  /*
    Is the texture's timestamp even in media time?

    On this device it is not: `SurfaceTexture.getTimestamp` returns a
    `System.nanoTime`-based value, about forty-nine hours of uptime, in the
    domain of the release time rather than of the presentation timestamp.
    Treating it as media time called every instant a wrong acquisition — a
    broken check reporting a broken pipeline.

    So the domain is tested rather than assumed, and when it does not hold the
    identity check falls back to the paired metadata and says it could not
    separate a wrong acquisition from a wrong promotion.
  */
  const skews = inClip
    .filter((s) => s.texturePtsUs >= 0)
    .map((s) => Math.abs(s.texturePtsUs - s.ptsUs))
    .sort((a, b) => a - b)
  const textureInMediaTime =
    skews.length > 0 && skews[Math.floor(skews.length / 2)]! < 1_000_000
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
  const wrongInstants: WrongInstant[] = []
  for (const frame of plan.frames) {
    const projectUs = clip.timelineStartUs + Number(frame.outputPtsUs)
    if (inClip.length === 0) continue
    const boundary = projectUs < first || projectUs > last
    if (projectUs < first) leadingExcluded += 1
    else if (projectUs > last) trailingExcluded += 1
    else expectedInstants += 1

    const shown = displayedAt(inClip, projectUs)
    if (shown === null) {
      /*
        The boundary instants are checked too.

        They are excluded from the *coverage* arithmetic because the run never
        reached them, but their identity still matters: a leading instant is the
        seam, where the previous clip is still on screen, and dropping it from
        both metrics is how a wrong picture at a clip change goes unseen.
      */
      if (boundary) {
        wrongInstants.push({
          projectUs,
          expectedSourceFrame: frame.sourceFrameIndex,
          expectedSourcePtsUs: Number(frame.sourceTimeUs),
          shownSourceFrame: -1,
          shownPtsUs: -1,
          acquiredTexturePtsUs: -1,
          slot: -1,
          frameId: -1,
          submittedNs: 0,
          cause: 'uncovered',
          boundary,
        })
      }
      continue
    }
    if (!boundary) covered += 1

    /*
      Identity by source frame, not by timestamp.

      The submitted PTS is project time and the rule names a source frame, so
      the comparison maps the shown picture back through the same speed the
      compiler applied. A tolerance of one source frame absorbs the rounding
      between the two directions.
    */
    /*
      What the texture holds, not what the record claims it holds.

      The two are usually the same and the case where they are not is exactly a
      wrong acquisition: the picture on screen is the texture's content, and
      scoring the record's timestamp instead would call that instant correct.
    */
    const shownProjectUs = textureInMediaTime ? shown.texturePtsUs : shown.ptsUs
    const shownSourceUs = clip.sourceStartUs + (shownProjectUs - clip.timelineStartUs) * clip.speed
    const shownIndex = Math.floor((shownSourceUs * clip.sourceFps) / 1_000_000)
    if (Math.abs(shownIndex - frame.sourceFrameIndex) <= 1) continue
    if (!boundary) wrong += 1

    /*
      Three different faults, and they send the fix to three different places.

      The texture's own timestamp is what separates them: if it disagrees with
      the metadata the frame was recorded under, the pairing was wrong before
      the ring saw it. If it agrees and a different frame is on screen, the ring
      chose wrongly. If the right frame is on screen but arrived after its
      instant, nothing chose wrongly and it was simply late.
    */
    const acquired = shown.texturePtsUs
    const acquiredMatchesRecord =
      acquired < 0 || Math.abs(acquired - shown.ptsUs) <= Math.max(clip.sourceFps > 0 ? 1_000_000 / clip.sourceFps : 33_333, 16_000)
    let cause: WrongInstantCause
    if (textureInMediaTime && !acquiredMatchesRecord) cause = 'wrong-acquisition'
    else if (shown.submittedNs > 0 && shown.ptsUs < projectUs - outputIntervalUs) cause = 'late-delivery'
    else cause = 'wrong-promotion'

    wrongInstants.push({
      projectUs,
      expectedSourceFrame: frame.sourceFrameIndex,
      expectedSourcePtsUs: Number(frame.sourceTimeUs),
      shownSourceFrame: shownIndex,
      shownPtsUs: shownProjectUs,
      acquiredTexturePtsUs: acquired,
      slot: shown.slot,
      frameId: shown.frameId,
      submittedNs: shown.submittedNs,
      cause,
      boundary,
    })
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
    identity: {
      textureInMediaTime,
      medianTextureSkewUs: skews.length > 0 ? skews[Math.floor(skews.length / 2)]! : -1,
    },
    wrong: wrongInstants,
    // Every expected instant covered, by the frame the shared rule names, and
    // no picture held past its turn.
    pass:
      expectedInstants > 0 &&
      wrong === 0 &&
      covered === expectedInstants &&
      missedDeadlines === 0,
  }
}
