import { describe, expect, it } from 'vitest'
import { PHASE_MARK_PREFIX, summarisePhases } from '../src/tracePhases'
import type { TraceEvent } from '../src/previewTrace'

/**
 * The gate's arithmetic, tested where a device is not needed.
 *
 * Two of the defects found in this area were in the measurement rather than the
 * product — a stale frame counted as an absent one, and an alignment gate
 * reading an untrimmed file. A summariser that only ever runs against real
 * traces is one where that class of mistake is invisible until it has already
 * been reported as a result.
 */

let seq = 0
const at = (ms: number) => ms * 1_000_000

function sample(
  ms: number,
  offsetUs: number,
  over: Partial<Record<string, unknown>> = {},
): TraceEvent {
  return {
    seq: seq++,
    atNs: at(ms),
    type: 'sample',
    v: { videoPlaying: true, audioPlaying: true, pfFresh: true, offsetUs, ...over },
  }
}

const mark = (label: string, ms: number): TraceEvent => ({
  seq: seq++,
  atNs: at(ms),
  // The label travels in the payload; the type is always `mark`.
  type: 'mark',
  v: { label: `${PHASE_MARK_PREFIX}${label}` },
})

const system = (type: string, ms: number): TraceEvent => ({
  seq: seq++,
  atNs: at(ms),
  type,
  v: {},
})

const TOL = 60_000

describe('summarisePhases', () => {
  it('cuts the run at the gate marks and nowhere else', () => {
    const report = summarisePhases(
      [
        sample(0, 1000),
        // System events are not phase boundaries. Cutting on "not a sample"
        // would open a new phase at every hold, release and drift correction.
        system('sync.hold', 10),
        system('drift.correct', 20),
        // A mark without the prefix is somebody labelling their own run, not a
        // phase boundary.
        { seq: seq++, atNs: at(25), type: 'mark', v: { label: 'case' } },
        sample(30, 2000),
        mark('seam', 40),
        sample(50, 3000),
      ],
      TOL,
    )
    expect(report.phases.map((p) => p.label)).toEqual(['start', 'seam'])
    expect(report.phases[0]!.playingSamples).toBe(2)
    expect(report.phases[1]!.playingSamples).toBe(1)
  })

  it('fails the run when any playing sample is outside tolerance', () => {
    const report = summarisePhases([sample(0, 1000), sample(50, 70_000)], TOL)
    expect(report.pass).toBe(false)
    expect(report.worstAbsUs).toBe(70_000)
    expect(report.overToleranceSamples).toBe(1)
  })

  it('localises a failure to its phase instead of averaging it away', () => {
    const report = summarisePhases(
      [
        sample(0, 200_000),
        sample(50, 1000),
        mark('steady', 100),
        ...Array.from({ length: 20 }, (_, i) => sample(150 + i * 50, 2000)),
      ],
      TOL,
    )
    expect(report.phases[0]!.worstAbsUs).toBe(200_000)
    expect(report.phases[1]!.worstAbsUs).toBe(2000)
    expect(report.phases[1]!.overToleranceSamples).toBe(0)
    // The run still fails: localising is not softening.
    expect(report.pass).toBe(false)
  })

  it('counts a stale frame in the worst case and reports fresh beside it', () => {
    const report = summarisePhases(
      [
        sample(0, 5000),
        // What a person sees is the stale frame, so its offset is real.
        sample(50, 250_000, { pfFresh: false }),
      ],
      TOL,
    )
    expect(report.worstAbsUs).toBe(250_000)
    expect(report.freshWorstAbsUs).toBe(5000)
    expect(report.phases[0]!.stalePlayingSamples).toBe(1)
    // Quoting only the fresh figure is how a frozen picture passes a
    // synchronisation gate.
    expect(report.pass).toBe(false)
  })

  it('ignores samples where either player was not playing', () => {
    const report = summarisePhases(
      [
        sample(0, 1000),
        // A paused player's position does not advance, so its "offset" is not
        // drift and averaging it in would invent one.
        sample(50, 900_000, { audioPlaying: false }),
        sample(100, 900_000, { videoPlaying: false }),
      ],
      TOL,
    )
    expect(report.phases[0]!.playingSamples).toBe(1)
    expect(report.pass).toBe(true)
  })

  it('measures settling to the last excursion, not the first return', () => {
    const report = summarisePhases(
      [
        sample(0, 200_000),
        sample(50, 1000),
        // Out again: the phase had not settled at 50 ms.
        sample(100, 200_000),
        sample(150, 1000),
      ],
      TOL,
    )
    expect(report.phases[0]!.settledAfterUs).toBe(100_000)
  })

  it('reports -1 for a phase still outside tolerance at its last sample', () => {
    const report = summarisePhases([sample(0, 1000), sample(50, 200_000)], TOL)
    // Not a transient at all, and a settling time would read as though it were.
    expect(report.phases[0]!.settledAfterUs).toBe(-1)
  })

  it('reports the longest unbroken stale run, not the total', () => {
    const report = summarisePhases(
      [
        sample(0, 0, { pfFresh: false }),
        sample(50, 0, { pfFresh: false }),
        sample(100, 0),
        sample(150, 0, { pfFresh: false }),
      ],
      TOL,
    )
    expect(report.phases[0]!.stalePlayingSamples).toBe(3)
    expect(report.phases[0]!.longestStaleRun).toBe(2)
  })

  it('summarises an empty run without inventing a passing one', () => {
    const report = summarisePhases([], TOL)
    expect(report.phases).toHaveLength(1)
    expect(report.phases[0]!.playingSamples).toBe(0)
    // Vacuously true, and the sample count is what stops it being read as
    // evidence.
    expect(report.pass).toBe(true)
    expect(report.worstAbsUs).toBe(0)
  })
})
