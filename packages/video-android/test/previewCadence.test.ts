import { describe, expect, it } from 'vitest'
import { PREVIEW_OUTPUT_FPS, checkCadence, type CadenceClip } from '../src/previewCadence'
import type { SubmissionRecord } from '../src/submissionScoring'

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

/** Submissions exactly on the preview's output grid. */
function onGrid(clip: CadenceClip, count: number): SubmissionRecord[] {
  const step = Math.round(1_000_000 / PREVIEW_OUTPUT_FPS)
  return Array.from({ length: count }, (_, i) => ({
    frameId: i,
    epoch: 1,
    ptsUs: clip.timelineStartUs + i * step,
    intervalUs: step,
    submittedNs: i * step * 1000,
    occupancy: 2,
  }))
}

describe('preview cadence oracle', () => {
  it('expects about 90 output instants for a 6 s source at 2x', () => {
    // Three seconds of timeline at 30 fps. The source has 180 frames and most
    // of them must not appear.
    const result = checkCadence(CLIPB, onGrid(CLIPB, 90))
    expect(result.expectedInstants).toBeGreaterThanOrEqual(89)
    expect(result.expectedInstants).toBeLessThanOrEqual(91)
    expect(result.ruleSkippedSourceFrames).toBeGreaterThan(80)
  })

  it('does not require every source frame to appear', () => {
    const result = checkCadence(CLIPB, onGrid(CLIPB, 90))
    // 90 pictures for 180 source frames is the rule working, not loss.
    expect(result.submittedUnique).toBe(90)
    expect(result.wrongFrameInstants).toBe(0)
    expect(result.pass).toBe(true)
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
        occupancy: 2,
      })
    }
    const result = checkCadence(PROVA, submissions)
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
    const result = checkCadence(CLIPB, rows)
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
        occupancy: 2,
      })
    }
    const result = checkCadence(PROVA, submissions)
    // Two instants per picture is the rule, not a stall.
    expect(result.expectedHoldUs).toBe(step * 2)
    expect(result.missedDeadlines).toBe(0)
  })

  it('scores only the span actually covered', () => {
    // A run that stopped a third of the way in is not eighty missed deadlines.
    const result = checkCadence(CLIPB, onGrid(CLIPB, 30))
    expect(result.expectedInstants).toBeLessThanOrEqual(31)
    expect(result.uncoveredInstants).toBe(0)
  })

  it('does not pass a clip with no submissions', () => {
    const result = checkCadence(CLIPB, [])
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
    const result = checkCadence(CLIPB, rows.slice(1, rows.length - 1))
    expect(result.nominalInstants).toBeGreaterThanOrEqual(89)
    expect(result.leadingExcluded).toBe(1)
    expect(result.trailingExcluded).toBeGreaterThanOrEqual(1)
    // Every instant is accounted for: scored, or named as excluded.
    expect(result.expectedInstants + result.leadingExcluded + result.trailingExcluded).toBe(
      result.nominalInstants,
    )
  })

  it('accounts for every instant when nothing was submitted', () => {
    const result = checkCadence(CLIPB, [])
    expect(result.expectedInstants).toBe(0)
    expect(result.leadingExcluded).toBe(0)
    expect(result.trailingExcluded).toBe(0)
    expect(result.pass).toBe(false)
  })
})
