import { describe, expect, it } from 'vitest'
import {
  planClipShards,
  resampleClip,
  validateResampleRequest,
  VIDEO_RESAMPLE_VERSION,
  type ResampleRequest,
} from '../src/resample'

/**
 * The cadence rule, frozen.
 *
 * These tests exist **before** any backend implements them, and that ordering is
 * the point: a rule written after seeing what an encoder happened to produce is
 * a description of that encoder, not a contract it can be held to. What is
 * asserted here is what the exported pixels must show.
 */

const RATES = [0.1, 0.5, 1, 2, 5, 10]

const clip = (over: Partial<ResampleRequest> = {}): ResampleRequest => ({
  sourceStartUs: 0,
  sourceEndUs: 1_000_000,
  speed: 1,
  sourceFps: 30,
  targetFps: 30,
  ...over,
})

describe('the request is checked before it is planned', () => {
  it('refuses a rate that is not positive and finite', () => {
    for (const speed of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(validateResampleRequest(clip({ speed }))).not.toHaveLength(0)
    }
  })

  it('refuses an empty or inverted trim', () => {
    expect(validateResampleRequest(clip({ sourceStartUs: 5, sourceEndUs: 5 }))).not.toHaveLength(0)
    expect(validateResampleRequest(clip({ sourceStartUs: 10, sourceEndUs: 5 }))).not.toHaveLength(0)
  })

  it('throws rather than planning something it was told is wrong', () => {
    expect(() => resampleClip(clip({ speed: 0 }))).toThrow(/invalid resample request/)
  })
})

describe('output lands on the target grid at every rate', () => {
  it('spaces frames by exactly one target frame period', () => {
    for (const speed of RATES) {
      const plan = resampleClip(clip({ speed }))
      for (const frame of plan.frames) {
        // The grid is absolute, so the k-th frame is at k/fps regardless of
        // rate. Drift accumulates if each interval is added instead.
        expect(frame.outputPtsUs).toBe(Math.round((frame.outputIndex * 1_000_000) / 30))
      }
    }
  })

  it('holds the grid when the target rate does not divide a second evenly', () => {
    const plan = resampleClip(clip({ targetFps: 24, sourceEndUs: 1_000_000 }))
    expect(plan.frameCount).toBe(24)
    expect(plan.frames[1]!.outputPtsUs).toBe(41667)
    expect(plan.frames[23]!.outputPtsUs).toBe(958333)
  })

  it('counts frames as duration times rate, within one frame', () => {
    for (const speed of RATES) {
      const plan = resampleClip(clip({ speed }))
      const expected = (plan.durationUs * 30) / 1_000_000
      expect(Math.abs(plan.frameCount - expected)).toBeLessThanOrEqual(1)
    }
  })

  it('gives the duration the rate implies', () => {
    expect(resampleClip(clip({ speed: 0.1 })).durationUs).toBe(10_000_000)
    expect(resampleClip(clip({ speed: 0.5 })).durationUs).toBe(2_000_000)
    expect(resampleClip(clip({ speed: 1 })).durationUs).toBe(1_000_000)
    expect(resampleClip(clip({ speed: 2 })).durationUs).toBe(500_000)
    expect(resampleClip(clip({ speed: 5 })).durationUs).toBe(200_000)
    expect(resampleClip(clip({ speed: 10 })).durationUs).toBe(100_000)
  })
})

describe('below 1x, frames repeat deterministically', () => {
  it('repeats each source frame exactly 1/speed times at 0.5x', () => {
    const plan = resampleClip(clip({ speed: 0.5 }))
    expect(plan.frameCount).toBe(60)
    // Every source frame shown twice, in order, none skipped.
    expect(plan.frames.map((f) => f.sourceFrameIndex).slice(0, 8)).toEqual([0, 0, 1, 1, 2, 2, 3, 3])
    expect(plan.usedSourceFrameCount).toBe(30)
    expect(plan.droppedSourceFrameCount).toBe(0)
    expect(plan.repeatedFrameCount).toBe(30)
  })

  it('repeats each source frame ten times at 0.1x', () => {
    const plan = resampleClip(clip({ speed: 0.1 }))
    expect(plan.frameCount).toBe(300)
    expect(plan.frames.slice(0, 10).every((f) => f.sourceFrameIndex === 0)).toBe(true)
    expect(plan.frames[10]!.sourceFrameIndex).toBe(1)
    expect(plan.usedSourceFrameCount).toBe(30)
    expect(plan.droppedSourceFrameCount).toBe(0)
  })

  it('never interpolates: every shown frame is one the source contains', () => {
    const plan = resampleClip(clip({ speed: 0.1 }))
    for (const frame of plan.frames) {
      expect(Number.isInteger(frame.sourceFrameIndex)).toBe(true)
      expect(frame.sourceFrameIndex).toBeGreaterThanOrEqual(0)
      expect(frame.sourceFrameIndex).toBeLessThan(30)
    }
  })
})

describe('above 1x, source frames drop deterministically', () => {
  it('takes every second source frame at 2x', () => {
    const plan = resampleClip(clip({ speed: 2 }))
    expect(plan.frameCount).toBe(15)
    expect(plan.frames.map((f) => f.sourceFrameIndex)).toEqual([
      0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 26, 28,
    ])
    expect(plan.droppedSourceFrameCount).toBe(15)
    expect(plan.repeatedFrameCount).toBe(0)
  })

  it('takes every fifth and every tenth at 5x and 10x', () => {
    expect(resampleClip(clip({ speed: 5 })).frames.map((f) => f.sourceFrameIndex)).toEqual([
      0, 5, 10, 15, 20, 25,
    ])
    expect(resampleClip(clip({ speed: 10 })).frames.map((f) => f.sourceFrameIndex)).toEqual([
      0, 10, 20,
    ])
  })

  it('shows every source frame exactly once at 1x', () => {
    const plan = resampleClip(clip())
    expect(plan.frameCount).toBe(30)
    expect(plan.repeatedFrameCount).toBe(0)
    expect(plan.droppedSourceFrameCount).toBe(0)
    expect(plan.frames.map((f) => f.sourceFrameIndex)).toEqual(
      Array.from({ length: 30 }, (_, i) => i),
    )
  })
})

describe('trims are honoured in source time', () => {
  it('starts at the source frame the trim starts on', () => {
    const plan = resampleClip(clip({ sourceStartUs: 2_000_000, sourceEndUs: 5_000_000 }))
    expect(plan.frames[0]!.sourceFrameIndex).toBe(60)
    expect(plan.frames[plan.frameCount - 1]!.sourceFrameIndex).toBe(149)
    expect(plan.frameCount).toBe(90)
  })

  it('never shows a frame from outside the trim, at any rate', () => {
    for (const speed of RATES) {
      const plan = resampleClip(clip({ sourceStartUs: 2_000_000, sourceEndUs: 5_000_000, speed }))
      for (const frame of plan.frames) {
        expect(frame.sourceFrameIndex).toBeGreaterThanOrEqual(60)
        expect(frame.sourceFrameIndex).toBeLessThanOrEqual(149)
      }
    }
  })

  it('repeats the trim final frame rather than borrowing the next one', () => {
    // The last output instant can round a hair past the trim end.
    const plan = resampleClip(clip({ sourceStartUs: 0, sourceEndUs: 1_000_000, speed: 0.3 }))
    const last = plan.frames[plan.frameCount - 1]!
    expect(last.sourceFrameIndex).toBeLessThanOrEqual(29)
  })

  it('takes the frame showing at an instant, not the nearest one', () => {
    // A trim starting 90% into a source frame still shows that frame, because
    // that is what is on screen. Nearest-rounding would show the next one.
    const plan = resampleClip(clip({ sourceStartUs: 30_000, sourceEndUs: 130_000 }))
    expect(plan.frames[0]!.sourceFrameIndex).toBe(0)
  })
})

describe('a timeline of shards', () => {
  const requests: ResampleRequest[] = [
    { sourceStartUs: 2_000_000, sourceEndUs: 5_000_000, speed: 2, sourceFps: 30, targetFps: 30 },
    { sourceStartUs: 1_000_000, sourceEndUs: 3_000_000, speed: 0.5, sourceFps: 30, targetFps: 30 },
    { sourceStartUs: 7_000_000, sourceEndUs: 9_000_000, speed: 5, sourceFps: 30, targetFps: 30 },
  ]

  it('offsets each clip by the frames actually planned before it', () => {
    const shards = planClipShards(requests, 30)
    expect(shards.map((s) => s.plan.frameCount)).toEqual([45, 120, 12])
    expect(shards.map((s) => s.timelineOffsetUs)).toEqual([0, 1_500_000, 5_500_000])
  })

  it('leaves no gap and no overlap between clips', () => {
    const shards = planClipShards(requests, 30)
    for (let i = 1; i < shards.length; i += 1) {
      const previous = shards[i - 1]!
      const expected =
        previous.timelineOffsetUs + Math.round((previous.plan.frameCount * 1_000_000) / 30)
      expect(shards[i]!.timelineOffsetUs).toBe(expected)
    }
  })

  it('keeps every clip on one grid, so concatenation needs no re-encode', () => {
    const shards = planClipShards(requests, 30)
    for (const shard of shards) {
      for (const frame of shard.plan.frames) {
        const globalUs = shard.timelineOffsetUs + frame.outputPtsUs
        // The whole point of sharding: a global timestamp is still a multiple
        // of the target period, so the parts can be muxed rather than re-encoded.
        expect(Math.abs(globalUs - Math.round((globalUs * 30) / 1_000_000) * (1_000_000 / 30))).toBeLessThan(1)
      }
    }
  })

  it('gives native one addition to do and no timeline arithmetic', () => {
    const shards = planClipShards(requests, 30)
    // globalTimeUs = timelineOffsetUs + localPresentationTimeUs. Nothing else
    // about placement is derivable from, or needed by, a backend.
    const second = shards[1]!
    expect(second.timelineOffsetUs + second.plan.frames[0]!.outputPtsUs).toBe(1_500_000)
    expect(second.timelineOffsetUs + second.plan.frames[29]!.outputPtsUs).toBe(2_466_667)
  })

  it('stamps the schema version so a backend can refuse an unknown one', () => {
    expect(resampleClip(clip()).version).toBe(VIDEO_RESAMPLE_VERSION)
  })
})
