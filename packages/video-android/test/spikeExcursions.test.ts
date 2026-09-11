import { describe, expect, it } from 'vitest'
import { classifyExcursions, offsetAt, windowAround } from '../src/spikeExcursions'
import type { SpikeSample } from '../src/compositionSpike'

/**
 * The classifier's arithmetic, where a device is not needed.
 *
 * Every measurement mistake in this area so far has been in the instrument
 * rather than the subject — a stale frame counted as absent, an age taken from
 * the wrong boundary, a gate that passed on zero samples. A classifier that
 * only ever runs against real traces is one where the next of those is
 * invisible until it has been reported as a result.
 */

const MS = 1_000_000

function sample(over: Partial<SpikeSample> = {}): SpikeSample {
  const atNs = 1000 * MS
  return {
    seq: 0,
    atNs,
    positionUs: 1_000_000,
    playing: true,
    ready: true,
    epoch: 1,
    sinceEpochNs: 5000 * MS,
    frameId: 10,
    frameGeneration: 1,
    frameWindow: 0,
    framePtsUs: 1_000_000,
    frameMetadataNs: 0,
    frameReleaseNs: atNs,
    frameConsumedNs: atNs,
    frameAvailableNs: atNs,
    coalesced: 0,
    offered: 100,
    available: 100,
    taken: 100,
    readSpanNs: 200_000,
    ...over,
  }
}

describe('offsetAt', () => {
  it('brings the position back to the instant the frame was latched', () => {
    // The frame was latched 40 ms ago and the clock has moved 40 ms since, so
    // the two agree: subtracting them raw would invent a 40 ms error.
    const s = sample({
      atNs: 1040 * MS,
      positionUs: 1_040_000,
      frameConsumedNs: 1000 * MS,
      frameMetadataNs: 0,
    frameReleaseNs: 1000 * MS,
      framePtsUs: 1_000_000,
    })
    expect(offsetAt(s).atLatch).toBe(0)
  })

  it('separates the latch from the time the frame was asked to appear', () => {
    /*
      The measured shape on a Pixel 7: the consumer latches about 34 ms before
      the intended presentation, so the two boundaries disagree by that much
      and the choice of boundary moves the verdict. Reported, not chosen.
    */
    const s = sample({
      atNs: 1040 * MS,
      positionUs: 1_040_000,
      frameConsumedNs: 1000 * MS,
      frameMetadataNs: 0,
    frameReleaseNs: 1034 * MS,
      framePtsUs: 1_000_000,
    })
    expect(offsetAt(s).atLatch).toBe(0)
    expect(offsetAt(s).atIntended).toBe(34_000)
  })
})

/**
 * A short run with the clock observably advancing and frames latched at their
 * own instant, so the sample under test is the only thing that differs.
 *
 * The classifier refuses to judge a clock it has not seen move, which is
 * correct and means a one-sample fixture tests nothing.
 */
function advancingRun(
  count: number,
  last: Partial<SpikeSample> = {},
): SpikeSample[] {
  const rows = Array.from({ length: count }, (_, i) => {
    const atNs = (1000 + i * 16) * MS
    return sample({
      seq: i,
      atNs,
      positionUs: 1_000_000 + i * 16_000,
      framePtsUs: 1_000_000 + i * 16_000,
      frameConsumedNs: atNs,
      frameMetadataNs: 0,
    frameReleaseNs: atNs,
    })
  })
  rows[rows.length - 1] = { ...rows[rows.length - 1]!, ...last }
  return rows
}

describe('classifyExcursions', () => {
  it('judges only samples where playback was declared active', () => {
    const report = classifyExcursions([
      sample({ seq: 0, playing: false, framePtsUs: 500_000 }),
      sample({ seq: 1, ready: false }),
      // Advancing, so this one counts.
      sample({ seq: 2, atNs: 1016 * MS, positionUs: 1_016_000 }),
    ])
    expect(report.activeSamples).toBe(1)
    // Exposed, not dropped: a preparing interval that vanishes from the report
    // reads as a run that never had one.
    expect(report.preparingSamples).toBe(2)
  })

  it('does not pass a run that was never active', () => {
    const report = classifyExcursions([sample({ playing: false })])
    expect(report.activeSamples).toBe(0)
    expect(report.pass).toBe(false)
  })

  it('treats a player that says it is playing with a frozen clock as preparing', () => {
    /*
      Measured on a Pixel 7: `isPlaying` and `STATE_READY` were both true for
      fourteen seconds while the position stayed at zero and one frame had ever
      been latched. Scored, that interval reported a 13.9 second excursion.
    */
    const frozen = Array.from({ length: 30 }, (_, i) =>
      sample({ seq: i, atNs: (1000 + i * 16) * MS, positionUs: 0, framePtsUs: 0 }),
    )
    const report = classifyExcursions(frozen)
    expect(report.activeSamples).toBe(0)
    expect(report.preparingSamples).toBe(30)
    expect(report.excursions).toHaveLength(0)
  })

  it('states uncertainty without deducting it from an excursion', () => {
    const rows = advancingRun(4)
    const lastAt = rows[3]!.atNs
    rows[3] = { ...rows[3]!, positionUs: rows[3]!.framePtsUs + 95_000, atNs: lastAt }
    const report = classifyExcursions(rows)
    expect(report.uncertainty.frameQuantumUs).toBe(16_667)
    // 95 ms measured stays 95 ms reported, whatever the instrument's error bar.
    expect(report.excursions[0]!.offsetUs).toBe(95_000)
    expect(report.worstAbsUs).toBe(95_000)
  })

  it('treats a frame from before the epoch as preparing, not as an excursion', () => {
    const atNs = 5000 * MS
    const report = classifyExcursions([
      sample({
        seq: 0,
        atNs,
        // The epoch began 100 ms ago; this frame was latched before that, so
        // the picture for this position has not arrived yet.
        sinceEpochNs: 100 * MS,
        frameConsumedNs: atNs - 300 * MS,
        frameMetadataNs: 0,
    frameReleaseNs: atNs - 300 * MS,
        positionUs: 2_000_000,
        framePtsUs: 1_500_000,
      }),
    ])
    // Judging it would report an excursion the size of the seek, which says
    // nothing about synchronisation.
    expect(report.activeSamples).toBe(0)
    expect(report.preparingSamples).toBe(1)
    expect(report.excursions).toHaveLength(0)
    // And it is not a pass either: nothing was judged.
    expect(report.pass).toBe(false)
  })

  it('still names a generation change across otherwise-current frames', () => {
    const rows = advancingRun(4, { frameGeneration: 2, positionUs: 9_000_000 })
    const report = classifyExcursions(rows)
    expect(report.excursions[0]!.cause).toBe('cross-epoch')
  })

  it('does not charge a pause to synchronisation at the moment of release', () => {
    /*
      Measured at 13.9 s: the readiness gate released on a frame whose position
      matched the epoch but which had been latched while paused. The picture was
      correct — the frame showed exactly the position the audio started at — so
      the only thing 13.9 seconds long was the pause.
    */
    const rows = advancingRun(4)
    const at = rows[3]!.atNs
    rows[3] = {
      ...rows[3]!,
      // Latched half a second before playback was released, showing the right
      // position.
      frameConsumedNs: at - 500 * MS,
      frameMetadataNs: 0,
    frameReleaseNs: at - 500 * MS,
    }
    const report = classifyExcursions(rows)
    expect(report.excursions).toHaveLength(0)
    // Still counted and still reported, so the coverage is not lost.
    expect(report.preReleaseSamples).toBeGreaterThan(0)
  })

  it('counts the offset when audio advances and the picture stays behind', () => {
    /*
      The other half of the same rule. Clamping the reference to the release
      instant corrects the baseline; it must not excuse a picture that never
      catches up. Here the same pre-release frame is still displayed 200 ms
      later while the clock has moved on, and that is a real excursion.
    */
    const rows = advancingRun(20)
    const releaseAt = rows[1]!.atNs
    for (let i = 1; i < rows.length; i += 1) {
      rows[i] = {
        ...rows[i]!,
        // One frame, never replaced.
        frameConsumedNs: releaseAt - 500 * MS,
        frameMetadataNs: 0,
    frameReleaseNs: releaseAt - 500 * MS,
        framePtsUs: rows[1]!.framePtsUs,
      }
    }
    const report = classifyExcursions(rows)
    const last = report.excursions[report.excursions.length - 1]!
    expect(last.cause).toBe('pre-release-frame')
    // The audio ran on while the picture did not, and the offset is that gap.
    expect(last.offsetUs).toBeGreaterThan(60_000)
    expect(report.pass).toBe(false)
  })

  it('separates a stale pairing from a delayed presentation', () => {
    // Long enough that the playing interval began well before the stale frame
    // was latched — otherwise it is a pre-release frame, which is a different
    // and equally real thing.
    const staleRows = advancingRun(20)
    const last = staleRows.length - 1
    const staleAt = staleRows[last]!.atNs
    staleRows[last] = {
      ...staleRows[last]!,
      // Latched 200 ms ago — six frame intervals — so this reading is old,
      // whatever the picture is doing now.
      frameConsumedNs: staleAt - 200 * MS,
      frameMetadataNs: 0,
    frameReleaseNs: staleAt - 200 * MS,
    }
    expect(classifyExcursions(staleRows).excursions[0]!.cause).toBe('stale-pairing')

    const delayedRows = advancingRun(4)
    const delayedAt = delayedRows[3]!.atNs
    delayedRows[3] = {
      ...delayedRows[3]!,
      frameConsumedNs: delayedAt - 10 * MS,
      // Asked to present 80 ms before it was actually latched.
      frameMetadataNs: 0,
    frameReleaseNs: delayedAt - 90 * MS,
      framePtsUs: delayedRows[3]!.framePtsUs - 80_000,
    }
    expect(classifyExcursions(delayedRows).excursions[0]!.cause).toBe('delayed-presentation')
  })

  it('attributes an excursion just after a seek to the seek', () => {
    const report = classifyExcursions(
      advancingRun(4, { sinceEpochNs: 120 * MS, positionUs: 1_200_000 }),
    )
    expect(report.excursions[0]!.cause).toBe('first-frame-after-seek')
  })

  it('names an audio clock that jumped', () => {
    // 16 ms of wall clock, 400 ms of position.
    const report = classifyExcursions(advancingRun(4, { positionUs: 1_448_000 }))
    expect(report.excursions[0]!.cause).toBe('audio-discontinuity')
  })

  it('keeps every excursion rather than collapsing them by cause', () => {
    const rows = advancingRun(5)
    rows[3] = { ...rows[3]!, positionUs: rows[3]!.framePtsUs + 100_000 }
    rows[4] = { ...rows[4]!, positionUs: rows[4]!.framePtsUs + 100_000 }
    const report = classifyExcursions(rows)
    expect(report.excursions).toHaveLength(2)
  })
})

describe('windowAround', () => {
  it('retains the surrounding evidence, not just the sample', () => {
    const rows = Array.from({ length: 40 }, (_, i) =>
      sample({ seq: i, atNs: (1000 + i * 16) * MS }),
    )
    const around = windowAround(rows, 20, 250_000)
    // 250 ms either side at 16 ms per sample.
    expect(around.length).toBeGreaterThan(25)
    expect(around.some((s) => s.seq === 20)).toBe(true)
    expect(around.every((s) => Math.abs(s.atNs - rows[20]!.atNs) <= 250_000 * 1000)).toBe(true)
  })
})
