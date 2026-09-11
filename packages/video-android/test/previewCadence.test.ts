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
    texturePtsUs: clip.timelineStartUs + i * step,
    slot: i % 4,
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
        texturePtsUs: pts,
        slot: i % 4,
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
        texturePtsUs: PROVA.timelineStartUs + i * step * 2,
        slot: i % 4,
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

describe('wrong instant attribution', () => {
  it('separates a wrong acquisition from a wrong promotion', () => {
    /*
      The texture's own timestamp is what tells them apart. If it disagrees with
      the metadata the frame was recorded under, the pairing was wrong before
      the ring saw it and no promotion order would have helped.
    */
    const rows = onGrid(CLIPB, 90)
    // Frame 40's texture held something else entirely.
    rows[40] = { ...rows[40]!, texturePtsUs: rows[40]!.ptsUs + 900_000 }
    // Frame 60 was paired correctly, and a stale picture is on screen.
    rows[60] = { ...rows[60]!, ptsUs: rows[50]!.ptsUs, texturePtsUs: rows[50]!.ptsUs }

    const result = checkCadence(CLIPB, rows)
    const causes = result.wrong.map((w) => w.cause)
    expect(causes).toContain('wrong-acquisition')
    expect(result.wrong.some((w) => w.cause !== 'wrong-acquisition')).toBe(true)
  })

  it('carries the evidence each fault needs', () => {
    const rows = onGrid(CLIPB, 90)
    rows[40] = { ...rows[40]!, texturePtsUs: rows[40]!.ptsUs + 900_000 }
    const entry = checkCadence(CLIPB, rows).wrong.find((w) => w.cause === 'wrong-acquisition')!
    // Expected from the shared rule, acquired from the texture, submitted from
    // the ring — the three that have to be compared to place the fault.
    expect(entry.expectedSourceFrame).toBeGreaterThanOrEqual(0)
    expect(entry.acquiredTexturePtsUs).toBeGreaterThan(0)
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
    const result = checkCadence(CLIPB, rows)
    expect(result.leadingExcluded).toBe(5)
    const boundary = result.wrong.filter((w) => w.boundary)
    expect(boundary.length).toBeGreaterThan(0)
    expect(boundary.every((w) => w.cause === 'uncovered')).toBe(true)
  })
})

describe('texture timestamp domain', () => {
  it('refuses to compare a system-clock timestamp against media time', () => {
    /*
      Measured on a Pixel 7: `SurfaceTexture.getTimestamp` returns about
      175,110,822,173 us — forty-nine hours of uptime — not the frame's
      presentation time. Assuming the domain called all 300 instants of a
      correct clip a wrong acquisition.
    */
    const rows = onGrid(CLIPB, 90).map((r) => ({
      ...r,
      texturePtsUs: 175_110_822_173 + r.frameId * 33_333,
    }))
    const result = checkCadence(CLIPB, rows)
    expect(result.identity.textureInMediaTime).toBe(false)
    expect(result.identity.medianTextureSkewUs).toBeGreaterThan(1_000_000)
    // The check falls back rather than flooding: nothing is called a wrong
    // acquisition on evidence that cannot support it.
    expect(result.wrong.filter((w) => w.cause === 'wrong-acquisition')).toHaveLength(0)
    expect(result.pass).toBe(true)
  })

  it('uses the texture timestamp when it really is media time', () => {
    const result = checkCadence(CLIPB, onGrid(CLIPB, 90))
    expect(result.identity.textureInMediaTime).toBe(true)
    expect(result.identity.medianTextureSkewUs).toBe(0)
  })
})
