import { describe, expect, it } from 'vitest'
import { scoreSubmissions, type SubmissionRecord } from '../src/submissionScoring'
import type { SpikeSample } from '../src/compositionSpike'

/**
 * The interval metric, where a device is not needed.
 *
 * Its whole purpose is to stop a frame's own duration being charged to
 * synchronisation, which is what made the 0.5x clip — 66.7 ms per frame — look
 * worse than the 1x clip at identical quality.
 */

const MS = 1_000_000

function audio(atMs: number, positionUs: number): SpikeSample {
  return {
    seq: atMs,
    atNs: atMs * MS,
    positionUs,
    playing: true,
    ready: true,
    epoch: 1,
    sinceEpochNs: 5000 * MS,
    frameId: 0,
    frameGeneration: 1,
    frameWindow: 0,
    framePtsUs: positionUs,
    frameReleaseNs: atMs * MS,
    frameConsumedNs: atMs * MS,
    frameAvailableNs: atMs * MS,
    coalesced: 0,
    offered: 0,
    available: 0,
    taken: 0,
    readSpanNs: 0,
  }
}

const submission = (over: Partial<SubmissionRecord> = {}): SubmissionRecord => ({
  frameId: 1,
  epoch: 1,
  ptsUs: 1_000_000,
  intervalUs: 33_333,
  submittedNs: 1000 * MS,
  texturePtsUs: 1_000_000,
  slot: 0,
  occupancy: 2,
  acquiredMarker: -1,
  submittedMarker: -1,
  markerFailure: 'unread',
  levelDelta: -1,
  barDelta: -1,
  ...over,
})

describe('scoreSubmissions', () => {
  it('scores zero anywhere inside the frame’s valid interval', () => {
    const samples = [audio(990, 1_000_000), audio(1010, 1_020_000)]
    // The clock is 20 ms past the timestamp and still well inside the 33.3 ms
    // the frame is correct for.
    const report = scoreSubmissions([submission()], samples)
    expect(report.scored).toBe(1)
    expect(report.excursions).toHaveLength(0)
    expect(report.worstErrorUs).toBe(0)
    expect(report.pass).toBe(true)
  })

  it('does not penalise a 0.5x frame for being correct longer', () => {
    /*
      The case the point metric got wrong. A 0.5x clip holds each frame for
      66.7 ms of project time; a clock 60 ms past the timestamp is still looking
      at the right picture.
    */
    const samples = [audio(1000, 1_060_000), audio(1020, 1_080_000)]
    const report = scoreSubmissions([submission({ intervalUs: 66_667 })], samples)
    expect(report.worstErrorUs).toBe(0)
    expect(report.pass).toBe(true)
  })

  it('measures from the nearer edge once the clock leaves the interval', () => {
    const samples = [audio(1000, 1_120_000), audio(1020, 1_140_000)]
    const report = scoreSubmissions([submission()], samples)
    // 1_120_000 is 86,667 past the interval's end, not 120,000 past its start.
    expect(report.worstErrorUs).toBe(86_667)
    expect(report.excursions[0]!.signedUs).toBeGreaterThan(0)
    expect(report.pass).toBe(false)
  })

  it('signs the error so a late picture and an early one are distinguishable', () => {
    const early = scoreSubmissions([submission()], [audio(1000, 800_000), audio(1020, 820_000)])
    // The sound is behind the picture.
    expect(early.excursions[0]!.signedUs).toBeLessThan(0)
  })

  it('interpolates the clock at the submission instant', () => {
    // Rate 1x, so the clock between two samples is exact rather than guessed.
    const samples = [audio(900, 900_000), audio(1100, 1_100_000)]
    const report = scoreSubmissions([submission({ ptsUs: 1_000_000 })], samples)
    expect(report.excursions).toHaveLength(0)
  })

  it('reports a submission it could not pair rather than scoring it', () => {
    const report = scoreSubmissions([submission({ submittedNs: 9000 * MS })], [audio(1000, 1_000_000)])
    expect(report.unpaired).toBe(1)
    expect(report.scored).toBe(0)
    // Nothing was judged, so nothing passed.
    expect(report.pass).toBe(false)
  })

  it('reports the delivered cadence from consecutive submissions', () => {
    const samples = [audio(900, 900_000), audio(1200, 1_200_000)]
    const rows = [
      submission({ frameId: 1, ptsUs: 1_000_000, submittedNs: 1000 * MS }),
      submission({ frameId: 2, ptsUs: 1_033_333, submittedNs: 1033 * MS }),
      submission({ frameId: 3, ptsUs: 1_066_666, submittedNs: 1066 * MS }),
    ]
    const report = scoreSubmissions(rows, samples)
    // 30 fps delivered, which is what the 1x acceptance asks for.
    expect(report.cadenceUs.median).toBe(33_333)
    expect(report.cadenceUs.samples).toBe(2)
  })

  it('reports peak occupancy rather than assuming the cap', () => {
    const samples = [audio(900, 900_000), audio(1100, 1_100_000)]
    const report = scoreSubmissions(
      [submission({ occupancy: 2 }), submission({ frameId: 2, occupancy: 4 })],
      samples,
    )
    expect(report.peakOccupancy).toBe(4)
  })
})

describe('epoch boundaries', () => {
  it('refuses to interpolate the clock across a seek', () => {
    /*
      Measured: a frame submitted at 23.9 s was paired with a clock that had
      already jumped back to 21.2 s, and scored a 2.7 second error for a picture
      that was correct when it was handed over.
    */
    const before = { ...audio(1000, 23_900_000), epoch: 1 }
    const after = { ...audio(1100, 21_200_000), epoch: 2 }
    const report = scoreSubmissions(
      [submission({ ptsUs: 23_933_332, intervalUs: 66_666, submittedNs: 1050 * MS, epoch: 1 })],
      [before, after],
    )
    // The clock jumped backwards 2.7 s in 100 ms of wall clock: it was moved,
    // not advanced, so the sample on the submission's own side is used.
    expect(report.scored).toBe(1)
    expect(report.worstErrorUs).toBeLessThan(200_000)
  })
})

describe('frame-time tails', () => {
  it('reports the tail, not just the median', () => {
    /*
      A median at the output interval says nothing about the frame that took
      four times as long, and that is the frame somebody sees.
    */
    const samples = [audio(0, 0), audio(8000, 8_000_000)]
    const rows: SubmissionRecord[] = []
    let at = 1000 * MS
    for (let i = 0; i < 100; i += 1) {
      // One long gap among ninety-nine even ones.
      at += (i === 50 ? 150 : 33) * MS
      rows.push(submission({ frameId: i, ptsUs: 1_000_000 + i * 33_333, submittedNs: at }))
    }
    const report = scoreSubmissions(rows, samples)
    expect(report.frameTimeUs.p50).toBeGreaterThan(30_000)
    expect(report.frameTimeUs.p50).toBeLessThan(40_000)
    expect(report.frameTimeUs.max).toBeGreaterThan(140_000)
    expect(report.frameTimeUs.samples).toBe(99)
  })
})
