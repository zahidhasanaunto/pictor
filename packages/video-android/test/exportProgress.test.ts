import { describe, expect, it } from 'vitest'
import {
  HEARTBEAT_SOURCES,
  MAX_OBSERVED_HEARTBEAT_GAP_MS,
  STALL_GRACE_MS,
  createProgressReporter,
  createStallWatchdog,
  planProgressWeights,
  type ProgressPlan,
} from '../src/exportProgress'

/**
 * How far an export has got, and how to tell slow from stuck.
 *
 * Two things are easy to get wrong here and both are visible to a user. Progress
 * that goes backwards at a shard boundary reads as a broken export, and progress
 * that reaches 1 before the file is readable produces a "done" that cannot be
 * opened. Neither is caught by an end-to-end test that only checks the file.
 */

const plan = (over: Partial<ProgressPlan> = {}): ProgressPlan =>
  planProgressWeights({
    shards: [{ frames: 300 }, { frames: 60 }],
    audioSamples: 96_000,
    durationUs: 12_000_000,
    ...over,
  })

describe('weighting from planned work', () => {
  it('weights shards by their frame counts, not equally', () => {
    const p = plan()
    // 300 frames and 60 frames are not half the export each. Equal weights
    // would stall visibly on the long shard and race through the short one.
    expect(p.shardWeights[0]).toBeGreaterThan(p.shardWeights[1]!)
    expect(p.shardWeights[0]! / p.shardWeights[1]!).toBeCloseTo(5, 5)
  })

  it('gives every stage a share and sums to one', () => {
    const p = plan()
    const total =
      p.shardWeights.reduce((a, b) => a + b, 0) +
      p.audioWeight +
      p.muxWeight +
      p.publishWeight
    expect(total).toBeCloseTo(1, 10)
    expect(p.audioWeight).toBeGreaterThan(0)
    expect(p.muxWeight).toBeGreaterThan(0)
    // Reserved, so encoding everything cannot reach 1.
    expect(p.publishWeight).toBeGreaterThan(0)
  })

  it('handles a timeline with no audio', () => {
    const p = plan({ audioSamples: 0 })
    expect(p.audioWeight).toBe(0)
    const total =
      p.shardWeights.reduce((a, b) => a + b, 0) + p.muxWeight + p.publishWeight
    expect(total).toBeCloseTo(1, 10)
  })

  it('handles an empty timeline without dividing by zero', () => {
    const p = planProgressWeights({ shards: [], audioSamples: 0, durationUs: 0 })
    expect(Number.isFinite(p.muxWeight)).toBe(true)
    expect(p.muxWeight + p.publishWeight).toBeCloseTo(1, 10)
  })

  it('weighs cadence by output frames, so slow motion is not mistaken for stuck', () => {
    /*
      A 0.1x clip writes ten output frames per input and a 10x clip one per ten.
      Weighting by *output* frames is what makes the bar move at the rate the
      encoder writes; weighting by source frames would make the slow shard look
      stalled and the fast one instant.
    */
    const p = planProgressWeights({
      shards: [{ frames: 3000 }, { frames: 30 }],
      audioSamples: 0,
      durationUs: 101_000_000,
    })
    expect(p.shardWeights[0]! / p.shardWeights[1]!).toBeCloseTo(100, 6)
  })
})

describe('reporting', () => {
  const reporter = (over: Record<string, unknown> = {}) => {
    const seen: { progress: number; time: number }[] = []
    let clock = 0
    const r = createProgressReporter({
      plan: plan(),
      durationUs: 12_000_000,
      onProgress: (p) => seen.push({ ...p }),
      now: () => clock,
      ...over,
    })
    return { seen, r, tick: (ms: number) => { clock += ms } }
  }

  it('delivers nothing at all before work begins', () => {
    const { seen, r, tick } = reporter()
    // Refusals happen before `begin`. A bar that appears and vanishes is a
    // worse account of an export that never started than no bar at all.
    r.shard(0, 300)
    r.audio(96_000)
    r.muxed()
    tick(500)
    r.shard(1, 60)
    expect(seen).toEqual([])
  })

  it('does not re-send a value that has not changed', () => {
    const { seen, r, tick } = reporter()
    r.begin()
    for (let i = 0; i < 10; i += 1) {
      tick(500)
      r.shard(0, 150)
    }
    // One update for one change. Ten polls of an unchanged counter is ten
    // crossings that tell a host nothing it does not already have.
    expect(seen).toHaveLength(2)
  })

  it('emits zero exactly once, when work begins', () => {
    const { seen, r } = reporter()
    r.begin()
    r.begin()
    expect(seen).toEqual([{ progress: 0, time: 0 }])
  })

  it('never goes backwards, including across shard boundaries', () => {
    const { seen, r, tick } = reporter()
    r.begin()
    for (const [shard, done] of [[0, 300], [1, 10], [1, 60]] as const) {
      tick(200)
      r.shard(shard, done)
    }
    tick(200)
    r.audio(96_000)
    const values = seen.map((s) => s.progress)
    for (let i = 1; i < values.length; i += 1) {
      expect(values[i]!).toBeGreaterThanOrEqual(values[i - 1]!)
    }
  })

  it('refuses a regression rather than reporting it', () => {
    const { seen, r, tick } = reporter()
    r.begin()
    tick(200)
    r.shard(0, 300)
    const high = seen[seen.length - 1]!.progress
    tick(200)
    // A native counter that restarts must not drag the bar back.
    r.shard(0, 10)
    expect(seen[seen.length - 1]!.progress).toBeGreaterThanOrEqual(high)
  })

  it('reaches 1 only when the destination is complete', () => {
    const { seen, r, tick } = reporter()
    r.begin()
    tick(200); r.shard(0, 300)
    tick(200); r.shard(1, 60)
    tick(200); r.audio(96_000)
    // Everything encoded, nothing published: this must not read as finished.
    expect(seen[seen.length - 1]!.progress).toBeLessThan(1)
    tick(200); r.muxed()
    expect(seen[seen.length - 1]!.progress).toBeLessThan(1)
    r.complete()
    expect(seen[seen.length - 1]!.progress).toBe(1)
  })

  it('emits 1 exactly once', () => {
    const { seen, r } = reporter()
    r.begin()
    r.complete()
    r.complete()
    expect(seen.filter((s) => s.progress === 1)).toHaveLength(1)
  })

  it('clamps time to the project duration', () => {
    const { seen, r, tick } = reporter()
    r.begin()
    tick(200)
    r.shard(0, 100_000)
    expect(seen[seen.length - 1]!.time).toBeLessThanOrEqual(12_000_000)
  })

  it('throttles to a bounded rate rather than crossing per frame', () => {
    const { seen, r, tick } = reporter({ throttleMs: 150 })
    r.begin()
    for (let i = 1; i <= 300; i += 1) {
      tick(1)
      r.shard(0, i)
    }
    // 300 ticks over 300 ms at 150 ms spacing: a handful, not three hundred.
    expect(seen.length).toBeLessThanOrEqual(5)
  })

  it('survives a callback that throws', () => {
    let calls = 0
    const r = createProgressReporter({
      plan: plan(),
      durationUs: 12_000_000,
      now: () => calls * 1000,
      onProgress: () => {
        calls += 1
        throw new Error('host blew up')
      },
    })
    // A host's rendering bug must not abort an encode that is going fine.
    expect(() => {
      r.begin()
      r.shard(0, 300)
      r.complete()
    }).not.toThrow()
    expect(calls).toBeGreaterThan(0)
  })

  it('delivers nothing after it is stopped', () => {
    const { seen, r, tick } = reporter()
    r.begin()
    r.stop()
    tick(500)
    r.shard(0, 300)
    r.complete()
    expect(seen).toHaveLength(1)
  })
})

describe('the no-progress watchdog', () => {
  it('does not fire while work is advancing, however slowly', () => {
    const w = createStallWatchdog({ thresholdMs: STALL_GRACE_MS })
    let clock = 0
    // 0.1x work: one output frame every 300 ms for a minute. Slow, not stuck.
    for (let i = 0; i < 200; i += 1) {
      clock += 300
      w.advanced('shards', i + 1, clock)
      expect(w.stalledFor(clock)).toBeNull()
    }
  })

  it('fires only after the threshold with no advance at all', () => {
    const w = createStallWatchdog({ thresholdMs: 5000 })
    w.advanced('audio', 1, 0)
    expect(w.stalledFor(4999)).toBeNull()
    const verdict = w.stalledFor(5001)
    expect(verdict).toMatchObject({ stage: 'audio', units: 1 })
    expect(verdict!.idleMs).toBeGreaterThanOrEqual(5000)
  })

  it('names the stage it was in, so cleanup can report where it stopped', () => {
    const w = createStallWatchdog({ thresholdMs: 1000 })
    w.advanced('shards', 10, 0)
    w.advanced('concatenating', 1, 500)
    expect(w.stalledFor(1600)?.stage).toBe('concatenating')
  })

  it('resets on any advance, including a repeated unit count', () => {
    const w = createStallWatchdog({ thresholdMs: 1000 })
    w.advanced('shards', 5, 0)
    // A stage that reports the same count is still reporting: the pipeline is
    // alive even if this particular counter has not moved.
    w.advanced('shards', 5, 900)
    expect(w.stalledFor(1500)).toBeNull()
    expect(w.stalledFor(2000)).not.toBeNull()
  })

  it('stops once it has fired, so one wedge is one report', () => {
    const w = createStallWatchdog({ thresholdMs: 100 })
    w.advanced('audio', 1, 0)
    expect(w.stalledFor(200)).not.toBeNull()
    expect(w.stalledFor(300)).toBeNull()
  })

  it('is silent before any work is reported', () => {
    const w = createStallWatchdog({ thresholdMs: 100 })
    // Nothing has started; there is nothing to be stalled.
    expect(w.stalledFor(10_000)).toBeNull()
  })
})

describe('heartbeat is not progress', () => {
  it('treats a beat that moves nothing as liveness', () => {
    const w = createStallWatchdog({ thresholdMs: 1000 })
    // A long mux: batches keep arriving, the visible percentage barely moves.
    for (let t = 0; t <= 5000; t += 400) w.advanced('concatenating', 1, t)
    expect(w.stalledFor(5200)).toBeNull()
  })

  it('names every source a beat can come from', () => {
    // The list exists so a measured gap can be attributed to a stage rather
    // than to "the export".
    expect(HEARTBEAT_SOURCES).toContain('videoFrame')
    expect(HEARTBEAT_SOURCES).toContain('cadence')
    expect(HEARTBEAT_SOURCES).toContain('audioBlock')
    expect(HEARTBEAT_SOURCES).toContain('muxBatch')
    expect(HEARTBEAT_SOURCES).toContain('publishBytes')
  })

  it('is silent for a slow publication that is still copying', () => {
    const w = createStallWatchdog({ thresholdMs: 2000 })
    // Bytes trickling: slow, alive, and invisible to the progress bar.
    for (let t = 0; t <= 30_000; t += 1500) w.advanced('publishing', t, t)
    expect(w.stalledFor(31_000)).toBeNull()
  })
})

describe('the threshold is derived, not chosen', () => {
  it('sits at least three times above the longest measured silence', () => {
    /*
      Three times the worst legitimate gap, and the assertion says three rather
      than 2.9.

      An earlier version claimed "three times" over a 1668 ms measurement, where
      the true ratio was 2.9988 — so the test was rounded down to 2.9 to let a
      false sentence pass. A threshold is only derived if the number it is
      derived from actually supports it.
    */
    expect(STALL_GRACE_MS / MAX_OBSERVED_HEARTBEAT_GAP_MS).toBeGreaterThanOrEqual(3)
  })

  it('notices meaningfully before the platform timeout it pre-empts', () => {
    /*
      Media3's own stall detection was observed at 10.5 s. A watchdog at or past
      that is only ever the second thing to notice, and one just under it saves
      no useful time.

      Three seconds rather than "half", because the measured worst gap moved and
      half no longer fits above 3x it. That is the real state of the margins on
      this device — they are close — and a test that kept asserting the roomier
      version would be describing a threshold that no longer exists.
    */
    const PLATFORM_STALL_MS = 10_500
    expect(PLATFORM_STALL_MS - STALL_GRACE_MS).toBeGreaterThanOrEqual(3_000)
  })

  it('is the maximum of the series it claims to be derived from', () => {
    // The constant and the series cannot drift apart silently.
    expect(Math.max(274, 713, 468, 2046, 283, 404, 273)).toBe(MAX_OBSERVED_HEARTBEAT_GAP_MS)
  })

  it('would not fire on any measured case', () => {
    /*
      The production path, with all gate hashing off — per-shard as well as at
      the mux, which the first split missed. Worst per case over three passes.

      A watchdog calibrated on diagnostics guards a different export from the one
      that ships, and a single pass is not a maximum: this same 0.1x case read
      1668, 1426 and 2046 ms in three sessions.
    */
    const measured = [274, 713, 468, 2046, 283, 404, 273]
    for (const gap of measured) expect(gap).toBeLessThan(STALL_GRACE_MS)
  })
})
