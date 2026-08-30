import { describe, expect, it } from 'vitest'
import {
  beginPhase,
  CONVERGED_RUN,
  MAX_RECOVERY_SAMPLES,
  observe,
  recoveryFrames,
} from '../src/convergence'

const BOUND = 33_333 // one frame at 30 fps, in microseconds

/** Feed a list of offsets and return the final state plus each bucket. */
function feed(phase: Parameters<typeof beginPhase>[0], offsets: number[]) {
  let state = beginPhase(phase)
  const buckets: string[] = []
  for (const offset of offsets) {
    const step = observe(state, offset, BOUND)
    state = step.state
    buckets.push(step.bucket)
  }
  return { state, buckets }
}

describe('a transient closes when the offsets agree, not on a timer', () => {
  it('stays open while samples are out of bound', () => {
    const { state } = feed('seek', new Array(20).fill(200_000))
    expect(state.converged).toBe(false)
    expect(recoveryFrames(state)).toBeNull()
  })

  it('closes after a run of in-bound samples', () => {
    const { state } = feed('seek', new Array(CONVERGED_RUN).fill(1_000))
    expect(state.converged).toBe(true)
    expect(state.timedOut).toBe(false)
    expect(recoveryFrames(state)).toBe(CONVERGED_RUN)
  })

  it('needs the run to be consecutive', () => {
    // Seven good, one bad, then seven good: never eight in a row.
    const offsets = [
      ...new Array(CONVERGED_RUN - 1).fill(1_000),
      200_000,
      ...new Array(CONVERGED_RUN - 1).fill(1_000),
    ]
    expect(feed('seek', offsets).state.converged).toBe(false)
  })

  it('reports how long recovery took, not just that it happened', () => {
    const offsets = [...new Array(12).fill(200_000), ...new Array(CONVERGED_RUN).fill(500)]
    const { state } = feed('seek', offsets)
    expect(recoveryFrames(state)).toBe(12 + CONVERGED_RUN)
  })

  it('keeps the worst offset seen while recovering', () => {
    const { state } = feed('seek', [50_000, -900_000, 20_000, ...new Array(CONVERGED_RUN).fill(0)])
    expect(state.worstUs).toBe(900_000)
  })
})

describe('samples are never merged into the wrong bucket', () => {
  it('attributes everything before convergence to the transient', () => {
    const { buckets } = feed('seek', [200_000, 200_000])
    expect(buckets).toEqual(['seek', 'seek'])
  })

  it('attributes everything after convergence to steady state', () => {
    const offsets = [...new Array(CONVERGED_RUN).fill(100), 100, 100]
    const { buckets } = feed('rateChange', offsets)
    expect(buckets.slice(-2)).toEqual(['steady', 'steady'])
  })

  it('treats a steady phase as converged from the start', () => {
    const { buckets, state } = feed('steady', [1, 2, 3])
    expect(buckets).toEqual(['steady', 'steady', 'steady'])
    expect(state.samples).toHaveLength(0)
  })
})

describe('a phase that never converges is a failure, not an exclusion', () => {
  it('is closed by the safety net and marked', () => {
    const { state } = feed('seek', new Array(MAX_RECOVERY_SAMPLES).fill(500_000))
    expect(state.converged).toBe(true)
    expect(state.timedOut).toBe(true)
  })

  it('does not grow the exclusion window without bound', () => {
    const { state } = feed('seek', new Array(MAX_RECOVERY_SAMPLES + 50).fill(500_000))
    expect(state.recoverySamples).toBeLessThanOrEqual(MAX_RECOVERY_SAMPLES)
  })

  it('still reports the worst offset it saw', () => {
    const { state } = feed('source', new Array(MAX_RECOVERY_SAMPLES).fill(-750_000))
    expect(state.worstUs).toBe(750_000)
  })
})

describe('the bound is a magnitude, so early and late are treated alike', () => {
  it('accepts a negative offset inside the bound', () => {
    expect(feed('seek', new Array(CONVERGED_RUN).fill(-1_000)).state.converged).toBe(true)
  })

  it('rejects a negative offset outside it', () => {
    expect(feed('seek', new Array(CONVERGED_RUN).fill(-BOUND * 2)).state.converged).toBe(false)
  })
})
