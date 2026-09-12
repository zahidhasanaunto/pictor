import { describe, expect, it } from 'vitest'
import { scoreSubmissions, traceSeam, traceStartup, traceSubmission, type SubmissionRecord } from '../src/submissionScoring'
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
    frameMetadataNs: 0,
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
  acquiredNs: 1000 * MS,
  dueNs: 1000 * MS,
  promotedNs: 1000 * MS,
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

describe('traceSubmission', () => {
  /** A run of frames on a steady cadence, with one leg stretched. */
  function run(stretch: { at: number; leg: 'arrival' | 'due' | 'promotion' | 'submission'; byUs: number }) {
    const step = 33_333
    const records: SubmissionRecord[] = []
    for (let i = 0; i < 20; i += 1) {
      const submitted = i * step * 1000
      const extra = i === stretch.at ? stretch.byUs * 1000 : 0
      records.push(
        submission({
          frameId: i,
          ptsUs: i * step,
          submittedNs: submitted,
          // Walk the stamps back from submission so each leg is explicit.
          promotedNs: submitted - (stretch.leg === 'submission' ? extra : 0),
          dueNs: submitted - (stretch.leg === 'submission' ? extra : 0) - (stretch.leg === 'promotion' ? extra : 0),
          acquiredNs:
            submitted -
            (stretch.leg === 'submission' ? extra : 0) -
            (stretch.leg === 'promotion' ? extra : 0) -
            (stretch.leg === 'due' ? extra : 0),
          submittedMarker: i,
        }),
      )
    }
    return records
  }

  it('says which leg the time went into', () => {
    for (const leg of ['due', 'promotion', 'submission'] as const) {
      const trace = traceSubmission(run({ at: 10, leg, byUs: 120_000 }), [], 10)
      expect(trace.invalid).toBe(false)
      expect(trace.spentOn).toBe(leg)
    }
  })

  it('centres the window and keeps the neighbours', () => {
    const trace = traceSubmission(run({ at: 10, leg: 'due', byUs: 90_000 }), [], 10, 3)
    expect(trace.rows).toHaveLength(7)
    expect(trace.rows[3]!.frameId).toBe(10)
    // Both sides retained: a one-sided window cannot show a cadence break.
    expect(trace.rows[0]!.frameId).toBe(7)
    expect(trace.rows[6]!.frameId).toBe(13)
  })

  it('reports an unusable window instead of shortening it silently', () => {
    const records = run({ at: 10, leg: 'due', byUs: 0 })
    records[10] = { ...records[10]!, dueNs: 0, promotedNs: 0 }
    const trace = traceSubmission(records, [], 10)
    expect(trace.invalid).toBe(true)
    expect(trace.reason).toBe('incomplete stamps')
    // The rows are still there to look at; only the attribution is withheld.
    expect(trace.rows.length).toBeGreaterThan(0)
    expect(trace.spentOn).toBe('unknown')
  })

  it('says so when the frame is no longer retained', () => {
    const trace = traceSubmission(run({ at: 1, leg: 'due', byUs: 0 }), [], 9999)
    expect(trace.invalid).toBe(true)
    expect(trace.reason).toBe('frame not retained')
  })

  it('carries the audio clock the frame was scored against', () => {
    const records = run({ at: 10, leg: 'due', byUs: 90_000 })
    const scored = scoreSubmissions(records, [audio(0, 0), audio(660, 660_000)]).excursions
    const trace = traceSubmission(records, scoreSubmissions(records, [audio(0, 0), audio(660, 660_000)]).excursions.length > 0 ? scored : [], 10)
    // Present or explicitly absent, never silently zero.
    for (const row of trace.rows) expect(row.audioUs === -1 || row.audioUs >= 0).toBe(true)
  })
})

describe('where a frame spent its time', () => {
  /*
    Superseded by the seam case below, which is the shape actually measured.

    An overshoot past the due time is not itself the cost: a frame can miss its
    presentation time by 2 ms after 133 ms in which nothing arrived, and it is
    the 133 ms that matters. The rule therefore measures arrival from the
    previous submission and promotion from whichever of due and acquisition came
    later, so neither interval is counted twice.
  */
  it('still finds a genuine promotion delay when the frame arrived in time', () => {
    const step = 33_333
    const records: SubmissionRecord[] = []
    for (let i = 0; i < 10; i += 1) {
      // Offset so every stamp is positive: a zero stamp means "not recorded".
      const submitted = 1_000_000_000 + i * step * 1000
      const slow = i === 5
      records.push(
        submission({
          frameId: i,
          ptsUs: i * step,
          submittedNs: submitted,
          promotedNs: submitted,
          dueNs: submitted - (slow ? 120_000_000 : 7_000_000),
          // Acquired before its due time either way: the ring had it and waited.
          acquiredNs: submitted - (slow ? 200_000_000 : 44_000_000),
        }),
      )
    }
    expect(traceSubmission(records, [], 5).spentOn).toBe('promotion')
  })
})

describe('the seam, as measured', () => {
  /*
    The shape all four failing acceptance runs had, identically: steady cadence
    at 33 ms, then one frame at the clip boundary preceded by 133 ms in which
    nothing was acquired, missing its own due time by a couple of milliseconds.
    The cost is the gap, not the overshoot.
  */
  it('names the gap before the frame, not the couple of ms past its due time', () => {
    const step = 33_333
    const records: SubmissionRecord[] = []
    let submitted = 1_000_000_000
    for (let i = 0; i < 12; i += 1) {
      const seam = i === 8
      if (seam) submitted += 133_000_000
      else if (i > 0) submitted += step * 1000
      records.push(
        submission({
          frameId: i,
          ptsUs: i * step,
          submittedNs: submitted,
          promotedNs: submitted,
          // Late by 2 ms against its own due time, after a long silence.
          dueNs: submitted - (seam ? 13_000_000 : 8_700_000),
          acquiredNs: submitted - (seam ? 11_000_000 : 44_000_000),
        }),
      )
    }
    const trace = traceSubmission(records, [], 8)
    expect(trace.invalid).toBe(false)
    expect(trace.spentOn).toBe('arrival')
    // And the magnitude is reported, so the label cannot imply a small one.
    expect(trace.spentUs).toBeGreaterThan(100_000)
  })
})

describe('traceSeam', () => {
  /*
    Frames on cadence with one stage of one frame stretched.

    The delay carries forward to every frame after it, because a stall does:
    applying it to one row alone would put that frame's latch after the next
    frame's, which is an ordering no pipeline produces.
  */
  function frames(stretch: { at: number; stage: 'production' | 'graph' | 'consumer'; byMs: number }) {
    const out: SpikeSample[] = []
    let metadata = 1_000_000_000
    let graphShift = 0
    let latchShift = 0
    for (let i = 0; i < 12; i += 1) {
      const hit = i === stretch.at
      const extra = hit ? stretch.byMs * 1e6 : 0
      metadata += 33_333_000 + (hit && stretch.stage === 'production' ? extra : 0)
      if (hit && stretch.stage === 'graph') graphShift = extra
      if (hit && stretch.stage === 'consumer') latchShift = extra
      // The stretched frame carries the whole delay in its own stage; the ones
      // after it are simply shifted, so their stages read normal.
      const available =
        metadata + 2_000_000 + (hit && stretch.stage === 'graph' ? extra : graphShift)
      const consumed =
        available + 3_000_000 + (hit && stretch.stage === 'consumer' ? extra : latchShift)
      out.push({
        ...audio(0, 0),
        seq: i,
        frameId: i,
        framePtsUs: 9_700_000 + i * 33_333,
        frameMetadataNs: metadata,
        frameAvailableNs: hit && stretch.stage === 'graph' ? available : available,
        frameConsumedNs: consumed,
      })
    }
    return out
  }

  it('separates a decoder gap from a graph gap from a latch gap', () => {
    for (const stage of ['production', 'graph', 'consumer'] as const) {
      const trace = traceSeam(frames({ at: 6, stage, byMs: 130 }), 10_000_000)
      expect(trace.invalid).toBe(false)
      expect(trace.owner).toBe(stage)
    }
  })

  it('measures the gap at both ends, because they can differ', () => {
    // The renderer kept producing and the consumer stopped latching: the
    // acquisition gap is large and the output gap is not, and reporting one
    // number would make those look the same.
    const trace = traceSeam(frames({ at: 6, stage: 'consumer', byMs: 130 }), 10_000_000)
    expect(trace.acquireGapUs).toBeGreaterThan(130_000)
    expect(trace.outputGapUs).toBeLessThan(40_000)
  })

  it('does not count a repeated frame as a stall', () => {
    // The poller ticks faster than frames arrive, so most samples carry the
    // frame before them. Counting those would report a gap on every tick.
    const rows = frames({ at: 6, stage: 'production', byMs: 130 })
    const padded = rows.flatMap((r) => [r, { ...r, seq: r.seq + 100 }])
    expect(traceSeam(padded, 10_000_000).acquireGapUs).toBe(
      traceSeam(rows, 10_000_000).acquireGapUs,
    )
  })

  it('refuses a window it cannot read rather than reporting a clean one', () => {
    const trace = traceSeam(frames({ at: 6, stage: 'graph', byMs: 0 }).slice(0, 2), 10_000_000)
    expect(trace.invalid).toBe(true)
    expect(trace.owner).toBe('unknown')
  })
})

describe('traceStartup', () => {
  /*
    Two failures that look identical in a cadence result and need opposite
    fixes: frames never produced, and frames produced under the wrong label.
  */
  const CLIP = { sourceFps: 30, speed: 2 }
  const STEP = 1_000_000 / 30 / 2

  function build(frames: { source: number; marker: number }[]) {
    const samples: SpikeSample[] = []
    const records: SubmissionRecord[] = []
    for (let i = 0; i < frames.length; i += 1) {
      const f = frames[i]!
      const at = 1_000_000_000 + i * 33_333_000
      samples.push({
        ...audio(0, 0),
        seq: i,
        frameId: i,
        framePtsUs: Math.round(f.source * STEP),
        frameMetadataNs: at,
        frameAvailableNs: at + 2_000_000,
        frameConsumedNs: at + 4_000_000,
      })
      records.push(
        submission({
          frameId: i,
          ptsUs: Math.round(f.source * STEP),
          submittedNs: at + 5_000_000,
          acquiredNs: at + 4_000_000,
          dueNs: at + 3_000_000,
          promotedNs: at + 5_000_000,
          submittedMarker: f.marker,
        }),
      )
    }
    return { samples, records }
  }

  it('names frames the renderer never emitted', () => {
    // 0, 1, then a jump to 7: the pixels and the labels agree, and five source
    // frames simply never appeared.
    const { samples, records } = build(
      [0, 1, 7, 9, 11].map((n) => ({ source: n, marker: n })),
    )
    const trace = traceStartup(samples, records, CLIP)
    expect(trace.invalid).toBe(false)
    expect(trace.missingSourceFrames).toEqual([2, 3, 4, 5, 6, 8, 10])
    expect(trace.misassociated).toEqual([])
  })

  it('names frames whose pixels disagree with the time they were rendered under', () => {
    // Every source time was emitted, and one carries another frame's pixels.
    const { samples, records } = build(
      [0, 1, 2, 3, 4].map((n) => ({ source: n, marker: n === 2 ? 7 : n })),
    )
    const trace = traceStartup(samples, records, CLIP)
    expect(trace.misassociated).toEqual([2])
    // Not reported as missing: the renderer did emit that presentation time.
    expect(trace.missingSourceFrames).not.toContain(2)
  })

  it('keeps the two sides distinguishable when both are wrong', () => {
    const { samples, records } = build([
      { source: 0, marker: 0 },
      { source: 1, marker: 1 },
      { source: 7, marker: 9 },
    ])
    const trace = traceStartup(samples, records, CLIP)
    expect(trace.missingSourceFrames).toContain(2)
    expect(trace.misassociated).toEqual([2])
  })

  it('refuses rather than inventing a rate', () => {
    const { samples, records } = build([{ source: 0, marker: 0 }])
    expect(traceStartup(samples, records, { sourceFps: 0, speed: 2 }).invalid).toBe(true)
    expect(traceStartup([], [], CLIP).invalid).toBe(true)
  })
})
