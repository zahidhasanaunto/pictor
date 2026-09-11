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
  /**
   * How far off the shown frame was, counted in source frames.
   *
   * Keyed by `shown - expected`, over every scored instant whose identity was
   * established — the correct ones included, so the shape of the whole run is
   * visible rather than only its tail. This is what separates a picture that is
   * one source frame early from one that is a third of a second stale, and at
   * 2x those are 8.3 ms and 330 ms of project time: the same count of "wrong
   * instants" and completely different defects.
   */
  offsets: Record<string, number>
  /**
   * The largest offset, in project time rather than in source frames.
   *
   * The conversion that makes the count mean something. One source frame at
   * speed `s` is `1 / sourceFps / s` of project time — 16.7 ms at 2x, 66.7 ms
   * at 0.5x — so the same offset of three frames is 50 ms in one clip and 200
   * ms in another. Judged against the synchronisation tolerance, not against
   * zero: a preview consumes a live decoder at its own display rate and cannot
   * seek to an exact source frame per instant the way an export does.
   */
  worstOffsetUs: number
  /** Whether the acquired-identity evidence was usable at all. */
  identity: CadenceIdentity
  /**
   * Wall-clock gaps between this clip's submissions.
   *
   * Per clip because the aggregate mixes rates: a 0.5x clip legitimately holds
   * each picture for two output intervals, so a global p95 at 66.7 ms is the
   * 0.5x clip behaving correctly and says nothing about whether the 2x clip
   * stalled. Reported separately so a delay cannot hide inside a hold.
   */
  frameTimeUs: { p50: number; p95: number; p99: number; max: number; samples: number }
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

/**
 * Why an instant showed the wrong picture.
 *
 * The first three are decided in pixels and name one place to look. The fourth
 * is what the metadata alone can support, which is less than it appears: on
 * this device `SurfaceTexture` reports a system-clock value, so an instant
 * classified without the marker cannot separate a frame acquired wrongly from a
 * frame chosen wrongly, and says so rather than picking one.
 *
 * @experimental
 */
export type WrongInstantCause =
  /**
   * The expected frame's pixels never reached any slot in this clip.
   *
   * Nothing downstream could have shown it. The fault is decode, acquisition or
   * the copy into the ring.
   */
  | 'not-delivered'
  /**
   * The expected frame's pixels were in the ring, and a different frame was
   * submitted.
   *
   * The fault is the choice, not the supply.
   */
  | 'wrong-selection'
  /**
   * The submitted picture no longer held the frame its slot was filled with.
   *
   * A wrapped texture aliases storage the ring may redraw. This is that storage
   * changing under a picture composition still holds, and it is the one cause
   * here that is a correctness defect in the ring's own contract.
   */
  | 'storage-aliased'
  /**
   * The wrong picture, and the evidence cannot say whether it was acquired or
   * chosen wrongly.
   *
   * What the metadata supports with the probe off. Not a third fault: a
   * placeholder for an attribution not yet made.
   */
  | 'wrong-submitted-identity'
  /**
   * The right frame, submitted after the instant it belonged to.
   *
   * Kept separate because its evidence is independent of the disputed pairing:
   * it compares the ring's own submission time and project timestamp, neither
   * of which comes from the texture.
   */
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
  /** The frame index in the pixels of the slot, and of the submitted picture. */
  acquiredMarker: number
  submittedMarker: number
  slot: number
  frameId: number
  submittedNs: number
  cause: WrongInstantCause
  /** True when the instant lies outside the scored span. */
  boundary: boolean
}

/** What the texture timestamp turned out to be. @experimental */
export type TimestampDomain =
  /** Comparable with the clip's media time. */
  | 'media'
  /** A system-clock value: `System.nanoTime()`, as measured on this device. */
  | 'system'
  /** Nothing was recorded, so there is nothing to establish. */
  | 'unknown'

/** @experimental */
export interface CadenceIdentity {
  /**
   * The domain the texture timestamps were established to be in.
   *
   * Recorded rather than assumed, and recorded even when it is the one that
   * makes the check weaker. It was `media` by assumption for one whole run and
   * the assumption was wrong by forty-eight hours.
   */
  timestampDomain: TimestampDomain
  medianTextureSkewUs: number
  /**
   * Whether identity came from the pixels.
   *
   * When false, the fallback compares submitted timestamps — which on a
   * `system` domain cannot uniquely associate a buffer with a frame. Every
   * instant is then counted `identityUnverified` and the clip cannot pass. A
   * fallback that quietly declared those instants correct would be restoring
   * confidence the evidence does not support.
   */
  pixelIdentity: boolean
  /** Instants whose identity could not be established either way. */
  identityUnverified: number
  /** Distinct frame indices read out of the ring for this clip. */
  deliveredFrames: number
  /** Bands that were read, and bands that failed. */
  markersRead: number
  markersFailed: number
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
  const medianSkewUs = skews.length > 0 ? skews[Math.floor(skews.length / 2)]! : -1
  const timestampDomain: TimestampDomain =
    skews.length === 0 ? 'unknown' : medianSkewUs < 1_000_000 ? 'media' : 'system'
  const unique = new Set(inClip.map((s) => s.ptsUs))

  /*
    What the pixels say arrived, and what they say was shown.

    `delivered` is every distinct frame index the ring actually held during this
    clip. It is what separates a frame that was never supplied from a frame that
    was supplied and not chosen — the distinction the timestamps could not make,
    and the reason for the band in the first place.
  */
  const delivered = new Set<number>()
  let markersRead = 0
  let markersFailed = 0
  for (const record of inClip) {
    if (record.acquiredMarker >= 0) delivered.add(record.acquiredMarker)
    if (record.submittedMarker >= 0) markersRead += 1
    else if (record.markerFailure !== '' && record.markerFailure !== 'unread') markersFailed += 1
  }
  const pixelIdentity = markersRead > 0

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
  let unverified = 0
  const offsets: Record<string, number> = {}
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
          acquiredMarker: -1,
          submittedMarker: -1,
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
    const shownProjectUs = timestampDomain === 'media' ? shown.texturePtsUs : shown.ptsUs
    const shownSourceUs = clip.sourceStartUs + (shownProjectUs - clip.timelineStartUs) * clip.speed
    /*
      The marker when there is one, the timestamp only when there is not.

      A read band names the frame outright; the derived index is an inference
      from the very association under test. When neither is available the
      instant is unverified rather than assumed correct.
    */
    const derivedIndex = Math.floor((shownSourceUs * clip.sourceFps) / 1_000_000)
    const shownIndex = shown.submittedMarker >= 0 ? shown.submittedMarker : derivedIndex
    const verified = shown.submittedMarker >= 0 || timestampDomain === 'media'
    if (!verified) {
      if (!boundary) unverified += 1
      continue
    }
    /*
      Counted before it is judged, and counted whether or not it passes.

      A pixel oracle can be exact, so it is: the rule names one source frame and
      the band says which one arrived. But "wrong" spans a frame that is 8.3 ms
      early and a frame that is a third of a second stale, and a count alone
      cannot tell them apart.
    */
    const offset = shownIndex - frame.sourceFrameIndex
    /*
      Over the scored span only.

      A boundary instant is one the run never reached, and what is on screen
      there is the previous clip or the last picture of this one — an offset of
      a few hundred frames that is not jitter and would swamp the distribution.
      Those instants are still checked; they appear in `wrong` flagged
      `boundary`, which is where they belong.
    */
    if (!boundary) {
      const key = String(offset)
      offsets[key] = (offsets[key] ?? 0) + 1
    }

    // A marker is exact; only the derived index needs the rounding slack.
    const slack = shown.submittedMarker >= 0 ? 0 : 1
    if (Math.abs(offset) <= slack) continue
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
    /*
      Late delivery first, because its evidence stands on its own.

      Both terms are the ring's own records — when it submitted, and what
      project time it recorded the frame under — and neither comes from the
      texture. It survives the timestamp-domain problem intact, which is why it
      stays a separate cause rather than folding into the unresolved one.
    */
    const late = shown.submittedNs > 0 && shown.ptsUs < projectUs - outputIntervalUs
    let cause: WrongInstantCause
    if (shown.submittedMarker >= 0) {
      if (shown.acquiredMarker >= 0 && shown.submittedMarker !== shown.acquiredMarker) {
        cause = 'storage-aliased'
      } else if (late) cause = 'late-delivery'
      else if (!delivered.has(frame.sourceFrameIndex)) cause = 'not-delivered'
      else cause = 'wrong-selection'
    } else if (late) cause = 'late-delivery'
    else cause = 'wrong-submitted-identity'

    wrongInstants.push({
      projectUs,
      expectedSourceFrame: frame.sourceFrameIndex,
      expectedSourcePtsUs: Number(frame.sourceTimeUs),
      shownSourceFrame: shownIndex,
      shownPtsUs: shownProjectUs,
      acquiredTexturePtsUs: acquired,
      acquiredMarker: shown.acquiredMarker,
      submittedMarker: shown.submittedMarker,
      slot: shown.slot,
      frameId: shown.frameId,
      submittedNs: shown.submittedNs,
      cause,
      boundary,
    })
  }

  const walls: number[] = []
  for (let i = 1; i < inClip.length; i += 1) {
    const gap = (inClip[i]!.submittedNs - inClip[i - 1]!.submittedNs) / 1000
    if (gap > 0) walls.push(gap)
  }
  walls.sort((a, b) => a - b)
  const tail = (fraction: number) =>
    walls.length === 0
      ? 0
      : Math.round(walls[Math.min(walls.length - 1, Math.floor(walls.length * fraction))]!)
  const frameTimes = {
    p50: tail(0.5),
    p95: tail(0.95),
    p99: tail(0.99),
    max: walls.length > 0 ? Math.round(walls[walls.length - 1]!) : 0,
    samples: walls.length,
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
    offsets,
    worstOffsetUs: Math.round(
      Object.keys(offsets).reduce((worst, k) => Math.max(worst, Math.abs(Number(k))), 0) *
        (clip.sourceFps > 0 ? 1_000_000 / clip.sourceFps / clip.speed : 0),
    ),
    identity: {
      timestampDomain,
      medianTextureSkewUs: medianSkewUs,
      pixelIdentity,
      identityUnverified: unverified,
      deliveredFrames: delivered.size,
      markersRead,
      markersFailed,
    },
    frameTimeUs: frameTimes,
    wrong: wrongInstants,
    // Every expected instant covered, by the frame the shared rule names, and
    // no picture held past its turn.
    /*
      An unverified instant is not a passing one.

      With the probe off and the timestamps in the system domain there is no
      evidence about which frame was shown, and a check that reported that
      absence as success would be the same mistake as the one the band was
      built to correct.
    */
    pass:
      expectedInstants > 0 &&
      wrong === 0 &&
      unverified === 0 &&
      covered === expectedInstants &&
      missedDeadlines === 0,
  }
}
