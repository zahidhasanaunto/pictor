import { describe, expect, it } from 'vitest'
import {
  createDriftMonitor,
  driftReport,
  markDiscontinuity,
  recordDrift,
  RECOVERY_SAMPLES,
  SETTLE_US,
  type DriftMonitor,
} from '../src/drift'

/**
 * Separating steady state from transients.
 *
 * The point of this module is to stop a single "max" number standing in for
 * two different claims. A 149 ms spike immediately after a seek and a 149 ms
 * spike in the middle of steady playback mean opposite things, and only the
 * second is a synchronisation failure.
 */

const feed = (m: DriftMonitor, samples: Array<[number, number]>) =>
  samples.reduce((acc, [drift, pos]) => recordDrift(acc, drift, pos), m)

describe('steady state', () => {
  it('reports percentiles over absolute offset', () => {
    const m = feed(createDriftMonitor(30), [
      [-10_000, 0], [5_000, 1], [-2_000, 2], [30_000, 3],
    ])
    const r = driftReport(m)
    expect(r.samples).toBe(4)
    expect(r.maxUs).toBe(30_000)
    expect(r.withinOneFrame).toBe(true)
  })

  it('fails the one-frame claim when any steady sample exceeds a frame', () => {
    const m = feed(createDriftMonitor(30), [[10_000, 0], [40_000, 1]])
    expect(driftReport(m).withinOneFrame).toBe(false)
  })

  it('makes no claim with no samples', () => {
    expect(driftReport(createDriftMonitor(30)).withinOneFrame).toBe(false)
  })
})

describe('transients are excluded from the steady-state figure', () => {
  it('does not count a post-seek spike as steady state', () => {
    let m = createDriftMonitor(30)
    m = markDiscontinuity(m, 0)
    m = recordDrift(m, -149_000, 0)
    for (let i = 0; i < RECOVERY_SAMPLES; i++) m = recordDrift(m, -20_000, 100_000 + i)
    const r = driftReport(m)
    expect(r.transientMaxUs).toBe(149_000)
    expect(r.samples).toBe(0)
  })

  it('requires recovery to be sustained, not a single lucky sample', () => {
    // One in-frame sample amid a filling pipeline closed the transient and let
    // the whole fill period count as steady state — reporting p50 49 ms for
    // playback whose settled offset was under 10 ms.
    let m = createDriftMonitor(30)
    m = markDiscontinuity(m, 0)
    m = recordDrift(m, -149_000, 0)
    m = recordDrift(m, -10_000, 1)
    m = recordDrift(m, -149_000, 2)
    expect(driftReport(m).samples).toBe(0)
  })

  it('resumes counting steady state once recovery is sustained', () => {
    let m = createDriftMonitor(30)
    m = markDiscontinuity(m, 0)
    m = recordDrift(m, -149_000, 0)
    for (let i = 0; i < RECOVERY_SAMPLES; i++) m = recordDrift(m, -10_000, 10 + i)
    m = recordDrift(m, -12_000, 200_000)
    expect(driftReport(m).samples).toBe(1)
  })

  it('stops excusing a transient that never recovers', () => {
    // Otherwise a permanently desynchronised stream reports a clean steady
    // state for ever, because every sample is still "settling".
    let m = createDriftMonitor(30)
    m = markDiscontinuity(m, 0)
    m = recordDrift(m, -900_000, 0)
    m = recordDrift(m, -900_000, SETTLE_US + 1)
    const r = driftReport(m)
    expect(r.samples).toBe(1)
    expect(r.withinOneFrame).toBe(false)
    expect(r.worstRecoveryUs).toBe(SETTLE_US)
  })

  it('counts each discontinuity separately', () => {
    let m = createDriftMonitor(30)
    for (const start of [0, 1_000_000, 2_000_000]) {
      m = markDiscontinuity(m, start)
      m = recordDrift(m, -100_000, start)
      for (let i = 0; i < RECOVERY_SAMPLES; i++) m = recordDrift(m, -5_000, start + 60_000)
    }
    expect(driftReport(m).transientCount).toBe(3 * (1 + RECOVERY_SAMPLES))
    expect(driftReport(m).worstRecoveryUs).toBe(60_000)
  })
})

describe('a frame is defined by the source rate', () => {
  it('uses the clip fps, not a constant', () => {
    expect(createDriftMonitor(60).frameUs).toBe(16_667)
    expect(createDriftMonitor(24).frameUs).toBe(41_667)
  })

  it('falls back sanely on a nonsense rate', () => {
    for (const fps of [0, -30, Number.NaN]) {
      expect(createDriftMonitor(fps).frameUs).toBe(33_333)
    }
  })
})
