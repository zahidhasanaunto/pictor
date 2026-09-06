import { describe, expect, it, vi } from 'vitest'
import { planProgressWeights } from '../src/exportProgress'
import { createProgressPump, type ProgressSnapshot } from '../src/exportProgressPump'

/**
 * Reading native counters, and what a host is allowed to see.
 *
 * The orderings that matter are the ones nobody can perform by hand: a counter
 * that restarts mid-shard, a mux that beats hundreds of times while the bar
 * barely moves, a callback that throws halfway through an encode, a watchdog and
 * a cancellation arriving in the same tick. All of them decide what a person
 * sees on a progress bar, and none of them is reachable from a device gate
 * reliably enough to be the only evidence.
 */

const plan = () =>
  planProgressWeights({
    shards: [{ frames: 300 }, { frames: 60 }],
    audioSamples: 12_000_000,
    durationUs: 12_000_000,
  })

const snap = (over: Partial<ProgressSnapshot> = {}): ProgressSnapshot => ({
  shards: [],
  audioSamples: 0,
  audioPlanned: 0,
  muxed: false,
  beats: 0,
  ...over,
})

function pump(over: Record<string, unknown> = {}) {
  const seen: { progress: number; time: number }[] = []
  const stalls: { stage: string; idleMs: number }[] = []
  let clock = 0
  let current = snap()
  const p = createProgressPump({
    plan: plan(),
    durationUs: 12_000_000,
    read: () => current,
    onProgress: (value) => seen.push({ ...value }),
    onStall: (verdict) => stalls.push({ stage: String(verdict.stage), idleMs: verdict.idleMs }),
    now: () => clock,
    ...over,
  })
  return {
    p,
    seen,
    stalls,
    set: (next: Partial<ProgressSnapshot>) => { current = snap({ ...current, ...next }) },
    /** Advance time and read once, as the production interval does. */
    step: (ms = 125, next: Partial<ProgressSnapshot> = {}) => {
      clock += ms
      current = snap({ ...current, ...next })
      p.tick()
    },
  }
}

describe('the first thing a host sees', () => {
  it('emits exactly one zero, and nothing before it', () => {
    const h = pump()
    expect(h.seen).toEqual([])
    h.p.begin()
    h.p.begin()
    expect(h.seen).toEqual([{ progress: 0, time: 0 }])
  })

  it('emits nothing at all if the export never begins', () => {
    const h = pump()
    // Everything that can refuse has already run by the time `begin` is
    // called. A bar that appears and vanishes claims work that never started.
    h.step(125, { shards: [10] })
    expect(h.seen).toEqual([])
  })
})

describe('what the bar is weighted by', () => {
  it('follows planned output frames, not shard count', () => {
    const h = pump()
    h.p.begin()
    h.step(200, { shards: [300, 0], beats: 1 })
    const afterLong = h.seen[h.seen.length - 1]!.progress
    h.step(200, { shards: [300, 60], beats: 2 })
    const afterShort = h.seen[h.seen.length - 1]!.progress
    // 300 frames then 60: the first step must be five times the second.
    expect(afterLong / (afterShort - afterLong)).toBeCloseTo(5, 4)
  })

  it('rescales native audio into the plan rather than counting it twice', () => {
    const h = pump()
    h.p.begin()
    // Native counts interleaved samples at its own rate; the plan counts what
    // the compiler predicted. Half done is half done in either currency.
    h.step(200, { audioSamples: 529_200, audioPlanned: 1_058_400, beats: 1 })
    const half = h.seen[h.seen.length - 1]!.progress
    h.step(200, { audioSamples: 1_058_400, audioPlanned: 1_058_400, beats: 2 })
    const full = h.seen[h.seen.length - 1]!.progress
    expect(full - half).toBeCloseTo(half, 4)
  })

  it('ignores audio entirely when the mix has not started', () => {
    const h = pump()
    h.p.begin()
    h.step(200, { audioSamples: 0, audioPlanned: 0, beats: 1 })
    expect(h.seen[h.seen.length - 1]!.progress).toBe(0)
  })
})

describe('monotonicity', () => {
  it('never goes backwards across shards, audio and the mux', () => {
    const h = pump()
    h.p.begin()
    const script: Partial<ProgressSnapshot>[] = [
      { shards: [100], beats: 1 },
      { shards: [300], beats: 2 },
      { shards: [300, 30], beats: 3 },
      { shards: [300, 60], beats: 4 },
      { audioSamples: 500_000, audioPlanned: 1_000_000, beats: 5 },
      { audioSamples: 1_000_000, audioPlanned: 1_000_000, beats: 6 },
      { muxed: true, beats: 7 },
    ]
    for (const step of script) h.step(200, step)
    h.p.complete()
    const values = h.seen.map((s) => s.progress)
    const times = h.seen.map((s) => s.time)
    for (let i = 1; i < values.length; i += 1) {
      expect(values[i]!).toBeGreaterThanOrEqual(values[i - 1]!)
      expect(times[i]!).toBeGreaterThanOrEqual(times[i - 1]!)
    }
  })

  it('refuses a native counter that restarts', () => {
    const h = pump()
    h.p.begin()
    h.step(200, { shards: [300], beats: 1 })
    const high = h.seen[h.seen.length - 1]!.progress
    // A retried shard restarts its counter. The bar must not follow it down.
    h.step(200, { shards: [5], beats: 2 })
    expect(h.seen[h.seen.length - 1]!.progress).toBeGreaterThanOrEqual(high)
  })
})

describe('what 1 means', () => {
  it('is not reached by encoding and muxing everything', () => {
    const h = pump()
    h.p.begin()
    h.step(200, { shards: [300, 60], audioSamples: 10, audioPlanned: 10, muxed: true, beats: 1 })
    // Everything native can report is done, and the file is not verified.
    expect(h.seen[h.seen.length - 1]!.progress).toBeLessThan(1)
  })

  it('is emitted exactly once, when the destination is verified', () => {
    const h = pump()
    h.p.begin()
    h.step(200, { shards: [300, 60], muxed: true, beats: 1 })
    h.p.complete()
    h.p.complete()
    expect(h.seen.filter((s) => s.progress === 1)).toHaveLength(1)
    expect(h.seen[h.seen.length - 1]!.progress).toBe(1)
  })

  it('is never emitted after a stop, as cancellation and failure both do', () => {
    const h = pump()
    h.p.begin()
    h.step(200, { shards: [150], beats: 1 })
    h.p.stop()
    h.p.complete()
    h.step(200, { shards: [300, 60], muxed: true, beats: 2 })
    expect(h.seen.some((s) => s.progress === 1)).toBe(false)
  })
})

describe('delivery rate', () => {
  it('crosses the bridge at the poll rate, not the frame rate', () => {
    const h = pump({ pollMs: 125 })
    h.p.begin()
    // 300 frames arriving over 300 ms. At 8 Hz that is a handful of crossings.
    for (let i = 1; i <= 300; i += 1) h.step(1, { shards: [i], beats: i })
    expect(h.seen.length).toBeLessThanOrEqual(4)
  })

  it('polls between 5 and 10 Hz by default', () => {
    const h = pump()
    expect(1000 / h.p.pollMs).toBeGreaterThanOrEqual(5)
    expect(1000 / h.p.pollMs).toBeLessThanOrEqual(10)
  })
})

describe('a host callback is not allowed to end an export', () => {
  it('survives a callback that throws every time', () => {
    let calls = 0
    const h = pump({
      onProgress: () => {
        calls += 1
        throw new Error('the indicator unmounted')
      },
    })
    expect(() => {
      h.p.begin()
      h.step(200, { shards: [300], beats: 1 })
      h.step(200, { muxed: true, beats: 2 })
      h.p.complete()
    }).not.toThrow()
    // Isolated, not silenced: it was called every time it should have been.
    expect(calls).toBeGreaterThanOrEqual(3)
  })
})

describe('the watchdog keys on beats, never on the bar', () => {
  it('stays silent through a long mux that moves the bar by nothing', () => {
    const h = pump({ thresholdMs: 5000 })
    h.p.begin()
    // 30 s of muxing: steady beats, an unchanged percentage.
    for (let i = 1; i <= 240; i += 1) h.step(125, { shards: [300, 60], beats: i })
    expect(h.stalls).toEqual([])
  })

  it('stays silent through 0.1x work that reports one frame a second', () => {
    const h = pump({ thresholdMs: 5000 })
    h.p.begin()
    for (let i = 1; i <= 60; i += 1) h.step(1000, { shards: [i], beats: i })
    expect(h.stalls).toEqual([])
  })

  it('fires once on true silence, naming where it stopped', () => {
    const h = pump({ thresholdMs: 5000 })
    h.p.begin()
    h.step(125, { shards: [120], beats: 5 })
    for (let i = 0; i < 80; i += 1) h.step(125)
    expect(h.stalls).toHaveLength(1)
    expect(h.stalls[0]!.stage).toBe('shards')
    expect(h.stalls[0]!.idleMs).toBeGreaterThanOrEqual(5000)
  })

  it('reports the mux rather than the shards when the shards are done', () => {
    const h = pump({ thresholdMs: 5000 })
    h.p.begin()
    h.step(125, { shards: [300, 60], audioPlanned: 100, audioSamples: 100, beats: 5 })
    for (let i = 0; i < 80; i += 1) h.step(125)
    expect(h.stalls[0]!.stage).toBe('concatenating')
  })

  it('reports publishing when the mux finished and nothing followed', () => {
    const h = pump({ thresholdMs: 5000 })
    h.p.begin()
    h.step(125, { shards: [300, 60], muxed: true, beats: 5 })
    for (let i = 0; i < 80; i += 1) h.step(125)
    expect(h.stalls[0]!.stage).toBe('publishing')
  })

  it('measures from the moment work began, not from the first poll', () => {
    const h = pump({ thresholdMs: 5000 })
    h.p.begin()
    // A first shard so slow it beats nothing for six seconds is still a stall;
    // seeding at `begin` is what makes that measurable rather than starting the
    // clock at whatever tick happened to arrive first.
    for (let i = 0; i < 60; i += 1) h.step(125)
    expect(h.stalls).toHaveLength(1)
  })

  it('delivers no further progress after it fires', () => {
    const h = pump({ thresholdMs: 1000 })
    h.p.begin()
    h.step(125, { shards: [10], beats: 1 })
    for (let i = 0; i < 20; i += 1) h.step(125)
    const afterStall = h.seen.length
    h.step(125, { shards: [300, 60], beats: 99 })
    expect(h.seen).toHaveLength(afterStall)
  })
})

describe('races settle exactly once', () => {
  it('reports a stall once however many ticks follow it', () => {
    const onStall = vi.fn()
    const h = pump({ thresholdMs: 1000, onStall })
    h.p.begin()
    h.step(125, { shards: [10], beats: 1 })
    for (let i = 0; i < 40; i += 1) h.step(125)
    expect(onStall).toHaveBeenCalledTimes(1)
  })

  it('cannot stall after it has been stopped', () => {
    const h = pump({ thresholdMs: 1000 })
    h.p.begin()
    h.step(125, { shards: [10], beats: 1 })
    // A cancellation stops the pump. The wedge detector must not then fire on
    // an export that has already settled as cancelled.
    h.p.stop()
    for (let i = 0; i < 40; i += 1) h.step(125)
    expect(h.stalls).toEqual([])
  })
})
