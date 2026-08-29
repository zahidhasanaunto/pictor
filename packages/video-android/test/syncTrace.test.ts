import { describe, expect, it } from 'vitest'
import {
  createSyncTrace,
  distribution,
  expectedPtsAt,
  record,
  syncReport,
  type SyncTrace,
  type TickSample,
} from '../src/syncTrace'

/**
 * The decomposition has to attribute correctly, because each cause has a
 * different fix and two of the wrong fixes — presenting future frames, nudging
 * the clock — improve the aggregate number while making playback worse.
 */

const FRAME = 33_333

const tick = (over: Partial<TickSample> = {}): TickSample => ({
  audioUs: 0,
  rawAgeUs: 0,
  correctionUs: 0,
  newestEligiblePtsUs: 0,
  presentedPtsUs: 0,
  tickIntervalUs: 16_000,
  queueDepth: 4,
  decoderLeadUs: 200_000,
  ...over,
})

const feed = (t: SyncTrace, samples: TickSample[]) => samples.reduce(record, t)

describe('expected frame at an audio instant', () => {
  it('is the newest frame boundary at or before it', () => {
    expect(expectedPtsAt(0, FRAME)).toBe(0)
    expect(expectedPtsAt(FRAME - 1, FRAME)).toBe(0)
    expect(expectedPtsAt(FRAME, FRAME)).toBe(FRAME)
    expect(expectedPtsAt(FRAME * 3 + 10, FRAME)).toBe(FRAME * 3)
  })

  it('treats zero and negative audio time as the start', () => {
    expect(expectedPtsAt(-5, FRAME)).toBe(0)
    expect(expectedPtsAt(0, FRAME)).toBe(0)
  })
})

describe('quantisation is bounded by one frame and is not a defect', () => {
  it('never exceeds a frame period', () => {
    let t = createSyncTrace(30)
    for (let i = 0; i < 200; i++) {
      const audioUs = i * 7_000
      t = record(t, tick({ audioUs, newestEligiblePtsUs: expectedPtsAt(audioUs, FRAME), presentedPtsUs: expectedPtsAt(audioUs, FRAME) }))
    }
    expect(syncReport(t).quantisation.max).toBeLessThan(FRAME)
  })
})

describe('decoder lateness', () => {
  it('fires when the frame that should be showing is not decoded yet', () => {
    // Audio at 3 frames, but nothing newer than frame 1 has been decoded.
    const t = feed(createSyncTrace(30), [
      tick({ audioUs: FRAME * 3, newestEligiblePtsUs: FRAME, presentedPtsUs: FRAME }),
    ])
    const r = syncReport(t)
    expect(r.decoderLateTicks).toBe(1)
    expect(r.decoderLate.max).toBe(FRAME * 2)
    expect(r.schedulerLateTicks).toBe(0)
  })

  it('fires when nothing at all is eligible', () => {
    const t = feed(createSyncTrace(30), [
      tick({ audioUs: FRAME * 2, newestEligiblePtsUs: null, presentedPtsUs: null }),
    ])
    expect(syncReport(t).decoderLateTicks).toBe(1)
  })

  it('does not fire when the right frame is available', () => {
    const t = feed(createSyncTrace(30), [
      tick({ audioUs: FRAME * 3 + 100, newestEligiblePtsUs: FRAME * 3, presentedPtsUs: FRAME * 3 }),
    ])
    expect(syncReport(t).decoderLateTicks).toBe(0)
  })
})

describe('scheduler lateness', () => {
  it('fires when an eligible frame was available and an older one was shown', () => {
    // This is the signature of a missed tick: the decoder did its job.
    const t = feed(createSyncTrace(30), [
      tick({ audioUs: FRAME * 3, newestEligiblePtsUs: FRAME * 3, presentedPtsUs: FRAME * 2 }),
    ])
    const r = syncReport(t)
    expect(r.schedulerLateTicks).toBe(1)
    expect(r.schedulerLate.max).toBe(FRAME)
    expect(r.decoderLateTicks).toBe(0)
  })

  it('fires when an eligible frame existed and nothing was shown', () => {
    const t = feed(createSyncTrace(30), [
      tick({ audioUs: FRAME, newestEligiblePtsUs: FRAME, presentedPtsUs: null }),
    ])
    expect(syncReport(t).schedulerLateTicks).toBe(1)
  })

  it('does not fire when the newest eligible frame is the one shown', () => {
    const t = feed(createSyncTrace(30), [
      tick({ audioUs: FRAME * 2 + 5, newestEligiblePtsUs: FRAME * 2, presentedPtsUs: FRAME * 2 }),
    ])
    expect(syncReport(t).schedulerLateTicks).toBe(0)
  })
})

describe('attribution names the cause to fix', () => {
  const late = (n: number, make: (i: number) => TickSample) =>
    feed(createSyncTrace(30), Array.from({ length: n }, (_, i) => make(i)))

  it('says nothing is wrong when p95 is inside a frame', () => {
    const t = late(100, (i) => tick({ audioUs: i * FRAME, newestEligiblePtsUs: i * FRAME, presentedPtsUs: i * FRAME }))
    expect(syncReport(t).dominant).toBe('none')
  })

  it('blames the decoder when frames are absent', () => {
    const t = late(100, (i) =>
      tick({ audioUs: i * FRAME, newestEligiblePtsUs: Math.max(0, (i - 4) * FRAME), presentedPtsUs: Math.max(0, (i - 4) * FRAME) }),
    )
    expect(syncReport(t).dominant).toBe('decoder')
  })

  it('blames the scheduler when frames are present but unselected', () => {
    const t = late(100, (i) =>
      tick({ audioUs: i * FRAME, newestEligiblePtsUs: i * FRAME, presentedPtsUs: Math.max(0, (i - 3) * FRAME) }),
    )
    expect(syncReport(t).dominant).toBe('scheduler')
  })
})

describe('distributions', () => {
  it('reports percentiles over absolute values', () => {
    const d = distribution([-10, 5, -20, 30, 1])
    expect(d.n).toBe(5)
    expect(d.max).toBe(30)
  })

  it('is empty-safe', () => {
    expect(distribution([])).toEqual({ n: 0, p50: 0, p95: 0, p99: 0, max: 0 })
  })
})
