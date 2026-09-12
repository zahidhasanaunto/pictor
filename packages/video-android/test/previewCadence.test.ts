import { describe, expect, it } from 'vitest'
import { resampleClip } from '@pictor-sdk/video-core'
import {
  PREVIEW_OUTPUT_FPS,
  PREVIEW_TOLERANCE_US,
  checkCadence,
  type CadenceClip,
} from '../src/previewCadence'
import type { SubmissionRecord } from '../src/submissionScoring'
import type { SpikeSample } from '../src/compositionSpike'

/**
 * The oracle, pinned where the first one was wrong.
 *
 * Counting source frames reported a 2x clip as delivering 98 of 180 with 58
 * missed intervals. The 180 assumed the preview outputs at the source's rate;
 * it outputs at its own, and above 1x the shared rule skips source frames by
 * design.
 */

const CLIPB: CadenceClip = {
  name: 'clipb 2x',
  timelineStartUs: 10_000_000,
  timelineEndUs: 13_000_000,
  sourceStartUs: 0,
  sourceEndUs: 6_000_000,
  speed: 2,
  sourceFps: 30,
}

const PROVA: CadenceClip = {
  name: 'prova 0.5x',
  timelineStartUs: 13_000_000,
  timelineEndUs: 33_000_000,
  sourceStartUs: 0,
  sourceEndUs: 10_000_000,
  speed: 0.5,
  sourceFps: 30,
}

/**
 * Submissions exactly on the preview's output grid, carrying correct markers.
 *
 * The expected index comes from `resampleClip`, the same rule the check scores
 * against, so a clean run is clean by construction rather than by the test
 * reimplementing the mapping and drifting from it.
 */
function onGrid(clip: CadenceClip, count: number): SubmissionRecord[] {
  const step = Math.round(1_000_000 / PREVIEW_OUTPUT_FPS)
  const plan = resampleClip({
    sourceStartUs: clip.sourceStartUs,
    sourceEndUs: clip.sourceEndUs,
    speed: clip.speed,
    sourceFps: clip.sourceFps,
    targetFps: PREVIEW_OUTPUT_FPS,
  })
  return Array.from({ length: count }, (_, i) => {
    const marker = plan.frames[Math.min(i, plan.frames.length - 1)]!.sourceFrameIndex
    return {
      frameId: i,
      epoch: 1,
      ptsUs: clip.timelineStartUs + i * step,
      intervalUs: step,
      submittedNs: i * step * 1000,
      texturePtsUs: clip.timelineStartUs + i * step,
      slot: i % 4,
      occupancy: 2,
      acquiredMarker: marker,
      submittedMarker: marker,
      markerFailure: '',
      // Parity unmeasured by default: these fixtures are about selection, and
      // a helper that silently passed parity would make that check vacuous.
      levelDelta: -1,
      barDelta: -1,
      acquiredNs: i * step * 1000,
      dueNs: i * step * 1000,
      promotedNs: i * step * 1000,
    }
  })
}

/**
 * The player's own clock, recorded independently of any frame.
 *
 * Position paired with monotonic time, which is what places an instant on the
 * wall clock. Deliberately not derived from the submissions: an offset taken
 * from frames absorbs whatever systematic delay the pipeline has.
 */
function clockFor(clip: CadenceClip, count = 700): SpikeSample[] {
  const step = Math.round(1_000_000 / PREVIEW_OUTPUT_FPS)
  return Array.from({ length: count }, (_, i) => ({
    seq: i,
    atNs: i * step * 1000,
    positionUs: clip.timelineStartUs + i * step,
    playing: true,
    ready: true,
    epoch: 1,
    sinceEpochNs: 0,
    frameId: i,
    frameGeneration: 1,
    frameWindow: 0,
    framePtsUs: clip.timelineStartUs + i * step,
    frameMetadataNs: 0,
    frameReleaseNs: 0,
    frameConsumedNs: 0,
    frameAvailableNs: 0,
    coalesced: 0,
    offered: 0,
    available: 0,
    taken: 0,
    readSpanNs: 0,
  }))
}

/** `checkCadence` with the clock it needs to place instants. */
function check(
  clip: CadenceClip,
  rows: SubmissionRecord[],
  toleranceUs = PREVIEW_TOLERANCE_US,
) {
  return checkCadence(clip, rows, PREVIEW_OUTPUT_FPS, toleranceUs, clockFor(clip))
}

/** The same run with rendering measured and correct. */
function withParity(rows: SubmissionRecord[]): SubmissionRecord[] {
  return rows.map((r) => ({ ...r, levelDelta: 0, barDelta: 0 }))
}

/** The same run with the probe off: metadata only. */
function unprobed(rows: SubmissionRecord[]): SubmissionRecord[] {
  return rows.map((r) => ({
    ...r,
    acquiredMarker: -1,
    submittedMarker: -1,
    markerFailure: 'unread',
    levelDelta: -1,
    barDelta: -1,
  }))
}

describe('preview cadence oracle', () => {
  it('expects about 90 output instants for a 6 s source at 2x', () => {
    // Three seconds of timeline at 30 fps. The source has 180 frames and most
    // of them must not appear.
    const result = check(CLIPB, onGrid(CLIPB, 90))
    expect(result.expectedInstants).toBeGreaterThanOrEqual(89)
    expect(result.expectedInstants).toBeLessThanOrEqual(91)
    expect(result.ruleSkippedSourceFrames).toBeGreaterThan(80)
  })

  it('does not require every source frame to appear', () => {
    const result = check(CLIPB, onGrid(CLIPB, 90))
    // 90 pictures for 180 source frames is the rule working, not loss.
    expect(result.submittedUnique).toBe(90)
    expect(result.wrongFrameInstants).toBe(0)
    expect(check(CLIPB, withParity(onGrid(CLIPB, 90))).pass).toBe(true)
  })

  it('passes a 0.5x clip that holds each source frame for two instants', () => {
    /*
      Below 1x the rule repeats: two output instants show one source frame, so
      unique pictures are half the instants and that is correct.
    */
    const step = Math.round(1_000_000 / PREVIEW_OUTPUT_FPS)
    const submissions: SubmissionRecord[] = []
    for (let i = 0; i < 120; i += 1) {
      // A new picture every second instant.
      const pts = PROVA.timelineStartUs + Math.floor(i / 2) * step * 2
      submissions.push({
        frameId: i,
        epoch: 1,
        ptsUs: pts,
        intervalUs: step * 2,
        submittedNs: i * step * 1000,
        texturePtsUs: pts,
        slot: i % 4,
        occupancy: 2,
        // The probe was off for these: identity comes from the timestamps,
        // which is the fallback these cases are about.
        acquiredMarker: -1,
        submittedMarker: -1,
        markerFailure: 'unread',
        levelDelta: -1,
        barDelta: -1,
        acquiredNs: 0,
        dueNs: 0,
        promotedNs: 0,
      })
    }
    const result = check(PROVA, submissions)
    expect(result.wrongFrameInstants).toBe(0)
    expect(result.medianHoldUs).toBe(step * 2)
  })

  it('counts a picture held past its turn as a missed deadline', () => {
    /*
      A stall produces no further submissions, so it cannot be found by counting
      uncovered instants — the span simply ends. It shows in the holds.
    */
    const rows = onGrid(CLIPB, 90)
    // A 300 ms gap in the middle: nine output instants with a stale picture.
    for (let i = 40; i < rows.length; i += 1) {
      rows[i] = { ...rows[i]!, ptsUs: rows[i]!.ptsUs + 300_000 }
    }
    const result = check(CLIPB, rows)
    expect(result.missedDeadlines).toBe(1)
    expect(result.expectedHoldUs).toBe(33_333)
    expect(result.pass).toBe(false)
  })

  it('does not call a 0.5x repeat a missed deadline', () => {
    const step = Math.round(1_000_000 / PREVIEW_OUTPUT_FPS)
    const submissions: SubmissionRecord[] = []
    for (let i = 0; i < 60; i += 1) {
      submissions.push({
        frameId: i,
        epoch: 1,
        ptsUs: PROVA.timelineStartUs + i * step * 2,
        intervalUs: step * 2,
        submittedNs: i * step * 2000,
        texturePtsUs: PROVA.timelineStartUs + i * step * 2,
        slot: i % 4,
        occupancy: 2,
        // The probe was off for these: identity comes from the timestamps,
        // which is the fallback these cases are about.
        acquiredMarker: -1,
        submittedMarker: -1,
        markerFailure: 'unread',
        levelDelta: -1,
        barDelta: -1,
        acquiredNs: 0,
        dueNs: 0,
        promotedNs: 0,
      })
    }
    const result = check(PROVA, submissions)
    // Two instants per picture is the rule, not a stall.
    expect(result.expectedHoldUs).toBe(step * 2)
    expect(result.missedDeadlines).toBe(0)
  })

  it('scores only the span actually covered', () => {
    // A run that stopped a third of the way in is not eighty missed deadlines.
    const result = check(CLIPB, onGrid(CLIPB, 30))
    expect(result.expectedInstants).toBeLessThanOrEqual(31)
    expect(result.uncoveredInstants).toBe(0)
  })

  it('does not pass a clip with no submissions', () => {
    const result = check(CLIPB, [])
    expect(result.expectedInstants).toBe(0)
    expect(result.pass).toBe(false)
  })
})

describe('boundary instants', () => {
  it('names the instants it excluded rather than losing them', () => {
    /*
      Why 299 and not 300. The clip's nominal instant count comes from the rule;
      the ones scored are those inside the span actually submitted. The
      difference is always at the edges, and both edges mean something: leading
      instants are the seam, where the previous clip was still on screen, and
      trailing ones are where the run had already moved on.
    */
    const rows = onGrid(CLIPB, 90)
    // Drop the first and last submission: one instant falls off each end.
    const result = check(CLIPB, rows.slice(1, rows.length - 1))
    expect(result.nominalInstants).toBeGreaterThanOrEqual(89)
    expect(result.leadingExcluded).toBe(1)
    expect(result.trailingExcluded).toBeGreaterThanOrEqual(1)
    // Every instant is accounted for: scored, or named as excluded.
    expect(result.expectedInstants + result.leadingExcluded + result.trailingExcluded).toBe(
      result.nominalInstants,
    )
  })

  it('accounts for every instant when nothing was submitted', () => {
    const result = check(CLIPB, [])
    expect(result.expectedInstants).toBe(0)
    expect(result.leadingExcluded).toBe(0)
    expect(result.trailingExcluded).toBe(0)
    expect(result.pass).toBe(false)
  })
})

describe('wrong instant attribution, in pixels', () => {
  it('charges a frame that had not arrived yet to delivery, not selection', () => {
    /*
      Measured at startup: the instant at 100 ms wants source frame 6 and shows
      frame 1, and frame 6 does arrive later in the clip. A clip-global check
      calls that a selection fault, which sends the fix to the ring; by that
      instant the frame was simply not there.
    */
    const rows = onGrid(CLIPB, 90)
    const wanted = rows[40]!.acquiredMarker
    // The instant shows a much older picture, and the frame it wanted arrives
    // only well after the instant has passed.
    rows[40] = { ...rows[40]!, acquiredMarker: rows[0]!.acquiredMarker, submittedMarker: rows[0]!.acquiredMarker }
    rows[70] = { ...rows[70]!, acquiredMarker: wanted }
    const wrong = check(CLIPB, rows).wrong.filter((w) => !w.boundary)
    expect(wrong).toHaveLength(1)
    expect(wrong[0]!.cause).toBe('not-delivered')
    expect(wrong[0]!.submittedMarker).toBe(rows[0]!.acquiredMarker)
  })

  it('separates a frame never delivered from one delivered and not chosen', () => {
    /*
      The distinction the timestamps could not make. Both instants show the
      wrong picture; one had no alternative available and the other did, and
      they send the fix to opposite ends of the pipeline.
    */
    const rows = onGrid(CLIPB, 90)
    const wanted40 = rows[40]!.acquiredMarker
    // Instant 40 shows an older frame, while the one it wanted is in the ring
    // on the next slot: the pixels were available and a different frame won.
    rows[40] = { ...rows[40]!, acquiredMarker: rows[20]!.acquiredMarker, submittedMarker: rows[20]!.acquiredMarker }
    // Delivered *before* the instant, so the pixels were there to choose.
    rows[39] = { ...rows[39]!, acquiredMarker: wanted40 }
    // Instant 60 shows a frame nothing ever acquired, and its own never arrived.
    rows[60] = { ...rows[60]!, acquiredMarker: 999, submittedMarker: 999 }

    const result = check(CLIPB, rows)
    const causes = result.wrong.map((w) => w.cause)
    expect(causes).toContain('wrong-selection')
    expect(causes).toContain('not-delivered')
  })

  it('names storage that changed under a picture composition still held', () => {
    // The slot was filled with one frame and handed over holding another. This
    // is the aliasing invariant failing, and it is the ring's own defect.
    const rows = onGrid(CLIPB, 90)
    rows[30] = { ...rows[30]!, submittedMarker: rows[30]!.acquiredMarker + 7 }
    const result = check(CLIPB, rows)
    expect(result.wrong.some((w) => w.cause === 'storage-aliased')).toBe(true)
  })

  it('keeps late delivery for the path with no pixel identity', () => {
    /*
      Its two terms are the ring's own submission time and project timestamp, so
      it survives the timestamp-domain problem that made the other causes
      unresolvable.
    */
    // Probe off, so identity comes from timestamps: that is the only path where
    // "the right frame, submitted late" can still make an instant wrong.
    const rows = unprobed(onGrid(CLIPB, 90))
    for (let i = 50; i <= 60; i += 1) {
      rows[i] = { ...rows[i]!, ptsUs: rows[20]!.ptsUs, texturePtsUs: rows[20]!.ptsUs }
    }
    const result = check(CLIPB, rows)
    expect(result.wrong.some((w) => w.cause === 'late-delivery')).toBe(true)
  })

  it('will not name a cause the pixels did not establish', () => {
    // Probe off: the wrong picture is visible, and which end of the pipeline
    // produced it is not. The cause says exactly that.
    const rows = unprobed(onGrid(CLIPB, 90))
    rows[60] = { ...rows[60]!, ptsUs: rows[20]!.ptsUs, texturePtsUs: rows[20]!.ptsUs }
    const result = check(CLIPB, rows)
    const named = result.wrong.map((w) => w.cause)
    expect(named).not.toContain('wrong-selection')
    expect(named).not.toContain('not-delivered')
  })

  it('carries the evidence each fault needs', () => {
    const rows = onGrid(CLIPB, 90)
    const wanted = rows[40]!.acquiredMarker
    const shown = rows[20]!.acquiredMarker
    rows[40] = { ...rows[40]!, acquiredMarker: shown, submittedMarker: shown }
    rows[39] = { ...rows[39]!, acquiredMarker: wanted }
    const entry = check(CLIPB, rows).wrong.find((w) => w.cause === 'wrong-selection')!
    // Expected from the shared rule, read from the slot, read from the picture
    // handed over — the three that place the fault.
    expect(entry.expectedSourceFrame).toBeGreaterThanOrEqual(0)
    expect(entry.acquiredMarker).toBe(shown)
    expect(entry.submittedMarker).toBe(shown)
    expect(entry.slot).toBeGreaterThanOrEqual(0)
    expect(entry.frameId).toBeGreaterThanOrEqual(0)
  })

  it('checks the excluded boundary instants rather than dropping them', () => {
    /*
      A leading instant is the seam, where the previous clip is still on screen.
      Excluding it from coverage is right; excluding it from the identity check
      is how a wrong picture at a clip change goes unseen by both metrics.
    */
    const rows = onGrid(CLIPB, 90).slice(5)
    const result = check(CLIPB, rows)
    expect(result.leadingExcluded).toBe(5)
    const boundary = result.wrong.filter((w) => w.boundary)
    expect(boundary.length).toBeGreaterThan(0)
    expect(boundary.every((w) => w.cause === 'uncovered')).toBe(true)
  })
})

describe('texture timestamp domain', () => {
  it('records the domain it established rather than assuming one', () => {
    /*
      Measured on a Pixel 7: `SurfaceTexture.getTimestamp` returns about
      175,110,822,173 us — forty-eight hours of uptime — not the frame's
      presentation time. Assuming the domain called all 300 instants of a
      correct clip a wrong acquisition.
    */
    const rows = onGrid(CLIPB, 90).map((r) => ({
      ...r,
      texturePtsUs: 175_110_822_173 + r.frameId * 33_333,
    }))
    const result = check(CLIPB, withParity(rows))
    expect(result.identity.timestampDomain).toBe('system')
    expect(result.identity.medianTextureSkewUs).toBeGreaterThan(1_000_000)
    // The markers still carry identity, so the clip is judged on those.
    expect(result.identity.pixelIdentity).toBe(true)
    expect(result.identity.identityUnverified).toBe(0)
    expect(result.pass).toBe(true)
  })

  it('reports unverified rather than restoring confidence it cannot support', () => {
    /*
      Probe off and the timestamps in the system domain: there is no evidence
      about which frame was shown. The earlier version fell back to the paired
      metadata and passed, which is the same mistake the band exists to correct.
    */
    const rows = unprobed(onGrid(CLIPB, 90)).map((r) => ({
      ...r,
      texturePtsUs: 175_110_822_173 + r.frameId * 33_333,
    }))
    const result = check(CLIPB, rows)
    expect(result.identity.pixelIdentity).toBe(false)
    expect(result.identity.identityUnverified).toBeGreaterThan(80)
    expect(result.pass).toBe(false)
  })

  it('uses the texture timestamp when it really is media time', () => {
    const result = check(CLIPB, unprobed(onGrid(CLIPB, 90)))
    expect(result.identity.timestampDomain).toBe('media')
    expect(result.identity.medianTextureSkewUs).toBe(0)
    expect(result.identity.identityUnverified).toBe(0)
  })

  it('reports frame-time tails per clip, where the rate is known', () => {
    /*
      The aggregate mixes rates: a 0.5x clip holds each picture for two output
      intervals by design, and a global p95 at 66.7 ms is that hold rather than
      a stall. Per clip, a delay cannot hide inside a legitimate one.
    */
    const result = check(PROVA, onGrid(PROVA, 120))
    expect(result.frameTimeUs.samples).toBe(119)
    expect(result.frameTimeUs.p50).toBe(33333)
  })
})

describe('offset distribution', () => {
  it('counts how far off each instant was, correct instants included', () => {
    const rows = onGrid(CLIPB, 90)
    rows[40] = { ...rows[40]!, submittedMarker: rows[40]!.acquiredMarker - 1, acquiredMarker: rows[40]!.acquiredMarker - 1 }
    const result = check(CLIPB, rows)
    expect(result.offsets['0']).toBeGreaterThan(80)
    expect(result.offsets['-1']).toBe(1)
  })

  it('converts the worst offset into project time, where it can be judged', () => {
    /*
      A count of wrong instants says nothing on its own. One source frame is
      16.7 ms of project time at 2x and 66.7 ms at 0.5x, and the tolerance the
      rest of the system is held to is 60 ms.
    */
    const rows = onGrid(CLIPB, 90)
    rows[40] = { ...rows[40]!, submittedMarker: rows[40]!.acquiredMarker - 3, acquiredMarker: rows[40]!.acquiredMarker - 3 }
    expect(check(CLIPB, rows).worstOffsetUs).toBe(50_000)

    const slow = onGrid(PROVA, 120)
    slow[40] = { ...slow[40]!, submittedMarker: slow[40]!.acquiredMarker - 1, acquiredMarker: slow[40]!.acquiredMarker - 1 }
    expect(check(PROVA, slow).worstOffsetUs).toBe(66_667)
  })
})

describe('two contracts', () => {
  /*
    An export selects the exact frame the rule names; a preview shows a
    temporally accurate picture and may drop frames while accelerated. Both are
    scored by this function, and which one is being scored is an argument.
  */
  function offBy(frames: number) {
    const rows = onGrid(CLIPB, 90)
    for (let i = 10; i < 80; i += 1) {
      const shifted = rows[i]!.acquiredMarker + frames
      rows[i] = { ...rows[i]!, acquiredMarker: shifted, submittedMarker: shifted }
    }
    return rows
  }

  it('accepts a preview one source frame off, and an export does not', () => {
    // One source frame at 2x is 16.7 ms of project time, well inside 60 ms.
    expect(PREVIEW_TOLERANCE_US).toBe(60_000)
    const rows = offBy(1)
    expect(check(CLIPB, rows).wrongFrameInstants).toBe(0)
    expect(check(CLIPB, rows, 0).wrongFrameInstants).toBe(70)
  })

  it('rejects a preview beyond the tolerance whichever contract is scored', () => {
    // Six source frames at 2x is 100 ms: not a dropped frame, a stale picture.
    const rows = offBy(6)
    expect(check(CLIPB, rows).wrongFrameInstants).toBe(70)
  })

  it('reports exact selection even when it is not required', () => {
    /*
      The tolerance is a decision, and a decision has to stay visible. Reporting
      only the tolerated count would make the preview look exact.
    */
    const result = check(CLIPB, offBy(1))
    expect(result.wrongFrameInstants).toBe(0)
    expect(result.exactInstants).toBeLessThan(result.expectedInstants)
    expect(result.offsets['1']).toBe(70)
    expect(result.worstOffsetUs).toBe(16_667)
  })
})

describe('rendering parity', () => {
  it('passes a picture drawn correctly, however late it was', () => {
    // Off by one source frame and rendered perfectly: temporally tolerated,
    // and parity has nothing to say about the timing either way.
    const rows = onGrid(CLIPB, 90).map((r) => ({
      ...r,
      acquiredMarker: r.acquiredMarker + 1,
      submittedMarker: r.submittedMarker + 1,
      levelDelta: 2,
      barDelta: 0.001,
    }))
    const result = check(CLIPB, rows)
    expect(result.parity.pass).toBe(true)
    expect(result.parity.measured).toBe(90)
  })

  it('fails a picture of the right frame drawn wrongly', () => {
    // The bar is 10% of the height out of place: a flip, an offset or a wrong
    // scale, none of which any amount of frame selection would fix.
    const rows = onGrid(CLIPB, 90)
    rows[30] = { ...rows[30]!, levelDelta: 0, barDelta: 0.1 }
    for (let i = 0; i < rows.length; i += 1) {
      if (i !== 30) rows[i] = { ...rows[i]!, levelDelta: 0, barDelta: 0 }
    }
    const result = check(CLIPB, rows)
    expect(result.parity.pass).toBe(false)
    expect(result.parity.failures).toBe(1)
    // Temporal selection was perfect, and says so.
    expect(result.wrongFrameInstants).toBe(0)
  })

  it('does not pass parity it never measured', () => {
    const result = check(CLIPB, onGrid(CLIPB, 90))
    expect(result.parity.measured).toBe(0)
    expect(result.parity.pass).toBe(false)
    expect(result.pass).toBe(false)
  })
})

describe('unverified instants stay in the denominator', () => {
  /*
    An instant whose identity could not be established is not an instant that
    did not happen. Dropping it would shrink the denominator and make a run
    that proved nothing look like a run that proved everything.
  */
  it('counts them as covered and expected, and names them', () => {
    const rows = unprobed(onGrid(CLIPB, 90)).map((r) => ({
      ...r,
      texturePtsUs: 175_110_822_173 + r.frameId * 33_333,
    }))
    const result = check(CLIPB, rows)
    expect(result.expectedInstants).toBeGreaterThan(80)
    expect(result.coveredInstants).toBe(result.expectedInstants)
    expect(result.identity.identityUnverified).toBe(result.expectedInstants)
    // Not counted as wrong either: unknown is its own answer.
    expect(result.wrongFrameInstants).toBe(0)
    expect(result.pass).toBe(false)
  })

  it('keeps a partly unverified run honest about both halves', () => {
    const rows = onGrid(CLIPB, 90).map((r, i) =>
      i % 2 === 0
        ? r
        : {
            ...r,
            submittedMarker: -1,
            acquiredMarker: -1,
            markerFailure: 'illegible',
            texturePtsUs: 175_110_822_173,
          },
    )
    const result = check(CLIPB, rows)
    expect(result.identity.identityUnverified).toBeGreaterThan(0)
    expect(result.identity.markersFailed).toBeGreaterThan(0)
    // The verified half is still scored; the unverified half is still counted.
    expect(result.coveredInstants).toBe(result.expectedInstants)
    expect(result.pass).toBe(false)
  })
})

describe('identity is judged as of the instant', () => {
  /*
    A frame that arrives after an instant was not on screen at it. Crediting it
    anyway makes a late pipeline look punctual, and the later the frame the
    better the score — which is backwards.
  */
  it('does not let a late arrival rescue the instant it missed', () => {
    const rows = onGrid(CLIPB, 90)
    const wanted = rows[40]!
    // The right frame, handed to composition a second and a half too late.
    rows[40] = { ...wanted, submittedNs: wanted.submittedNs + 1_500_000_000 }
    // Clean before the delay, and not after it: the same pixels, handed over
    // too late to have been on screen when they were wanted.
    expect(check(CLIPB, onGrid(CLIPB, 90)).wrongFrameInstants).toBe(0)
    const wrong = check(CLIPB, rows).wrong.filter((w) => !w.boundary)
    expect(wrong.length).toBeGreaterThan(0)
    // Every wrong instant shows an *older* picture, never the late arrival.
    for (const w of wrong) expect(w.submittedMarker).toBeLessThan(w.expectedSourceFrame)
  })

  it('still credits a frame submitted before its instant', () => {
    // Early is not late: a frame handed over ahead of its instant is on screen
    // when the instant arrives.
    const rows = onGrid(CLIPB, 90)
    rows[40] = { ...rows[40]!, submittedNs: rows[40]!.submittedNs - 10_000_000 }
    expect(check(CLIPB, rows).wrongFrameInstants).toBe(0)
  })
})

describe('a run that measured nothing is invalid', () => {
  /*
    Not a failing measurement — the absence of one. Three device runs once
    reported `wrong=0, worstOffset=0.0 ms` because a shifted button left the
    probe off, and a boolean could not tell that from a clean run.
  */
  it('returns invalid with the probe off, never pass', () => {
    const result = check(CLIPB, unprobed(onGrid(CLIPB, 90)))
    expect(result.verdict).toBe('invalid')
    expect(result.verdictReason).toContain('pixels')
    expect(result.pass).toBe(false)
  })

  it('returns invalid when nothing was submitted', () => {
    const result = check(CLIPB, [])
    expect(result.verdict).toBe('invalid')
    expect(result.verdictReason).toBe('no instants covered')
  })

  it('returns invalid when parity was never measured', () => {
    // Markers read, so identity is fine; rendering was simply not looked at.
    const result = check(CLIPB, onGrid(CLIPB, 90))
    expect(result.identity.pixelIdentity).toBe(true)
    expect(result.verdict).toBe('invalid')
    expect(result.verdictReason).toContain('parity')
  })

  it('separates a measured failure from an unmeasured one', () => {
    const rows = withParity(onGrid(CLIPB, 90))
    rows[40] = { ...rows[40]!, submittedMarker: rows[0]!.submittedMarker, acquiredMarker: rows[0]!.submittedMarker }
    const result = check(CLIPB, rows)
    expect(result.verdict).toBe('fail')
    expect(result.verdictReason).toContain('wrong')
  })

  it('passes only when everything was measured and clean', () => {
    const result = check(CLIPB, withParity(onGrid(CLIPB, 90)))
    expect(result.verdict).toBe('pass')
    expect(result.verdictReason).toBe('')
  })
})

describe('instants are placed from the player clock, not from frames', () => {
  /*
    A frame-derived offset absorbs whatever systematic delay the pipeline has:
    if every picture is handed over 80 ms late, the median offset is 80 ms late
    too and the run measures as punctual. The player's own clock is recorded
    independently and does not move with the frames.
  */
  it('still sees a uniformly late pipeline as late', () => {
    const rows = withParity(onGrid(CLIPB, 90)).map((r) => ({
      ...r,
      submittedNs: r.submittedNs + 120_000_000,
    }))
    const result = check(CLIPB, rows)
    expect(result.verdict).not.toBe('pass')
    // And the diagnostic says how far the two clocks disagree.
    expect(Math.abs(result.frameDerivedOffsetUs)).toBeGreaterThan(100_000)
  })

  it('refuses instants it cannot place rather than extrapolating across a pause', () => {
    // The clock stops halfway: the later instants belong to a segment the
    // samples never covered, and guessing where they fell would invent one.
    const clock = clockFor(CLIPB).slice(0, 20)
    const result = checkCadence(
      CLIPB,
      withParity(onGrid(CLIPB, 90)),
      PREVIEW_OUTPUT_FPS,
      PREVIEW_TOLERANCE_US,
      clock,
    )
    expect(result.unplaceableInstants).toBeGreaterThan(50)
    expect(result.verdict).toBe('invalid')
    expect(result.verdictReason).toContain('place')
  })

  it('will not bridge a seek, because project time jumped', () => {
    // Two segments either side of a seek: an instant between them has no
    // bracketing pair inside one epoch.
    const clock = clockFor(CLIPB).map((s, i) => (i > 40 ? { ...s, epoch: 2 } : s))
    const result = checkCadence(
      CLIPB,
      withParity(onGrid(CLIPB, 90)),
      PREVIEW_OUTPUT_FPS,
      PREVIEW_TOLERANCE_US,
      clock,
    )
    expect(result.unplaceableInstants).toBeGreaterThan(0)
    expect(result.verdict).toBe('invalid')
  })
})
