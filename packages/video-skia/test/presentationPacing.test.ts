import { describe, expect, it } from 'vitest'
import { MAX_PRESENTATION_LEAD_NS, pacingDecision } from '../src/presentationPacing'

/**
 * The four transitions this decision has to tell apart.
 *
 * Each of them was got wrong by the gap heuristic this replaces, and each
 * failure looked like something else: a seam that disengaged pacing read as
 * drift, and a slow first frame that engaged it read as a readiness timeout.
 */

const MS = 1e6
const NOW = 10_000 * MS

describe('pacingDecision', () => {
  it('latches at once after a long pause, because the transport is not streaming', () => {
    // The producer says so by returning no due time. Pacing the frame that a
    // readiness gate is waiting for deadlocks against it — measured at 3006 ms,
    // three transitions in four.
    expect(pacingDecision(0, NOW).latch).toBe(true)
  })

  it('latches at once for an explicit seek, for the same reason', () => {
    // A seek ends the stream: the frames in flight describe the position being
    // left, and their release times describe it too.
    expect(pacingDecision(0, NOW).latch).toBe(true)
  })

  it('keeps pacing across a normal seam, where playback never stopped', () => {
    /*
      The case the gap heuristic broke. A clip change produces a pause in the
      callbacks, and inferring "new stream" from that let every seam latch
      about 33.5 ms early.
    */
    const decision = pacingDecision(NOW + 20 * MS, NOW)
    expect(decision.latch).toBe(false)
    expect(decision.rejectedSchedule).toBe(false)
  })

  it('latches a delayed seam once its frame is due, without blocking', () => {
    // Deferred at 20 ms out, taken at 0. The wait happens across ticks; nothing
    // sleeps on the UI or GL thread.
    expect(pacingDecision(NOW + 20 * MS, NOW).latch).toBe(false)
    expect(pacingDecision(NOW + 20 * MS, NOW + 10 * MS).latch).toBe(false)
    expect(pacingDecision(NOW + 20 * MS, NOW + 20 * MS).latch).toBe(true)
    expect(pacingDecision(NOW + 20 * MS, NOW + 30 * MS).latch).toBe(true)
  })

  it('disregards a due time too far ahead to be a schedule', () => {
    /*
      Holding a frame holds its buffer. Hold enough and the queue fills,
      `onFrameAvailable` stops, and the picture freezes while every producer
      counter looks healthy — this pipeline has failed that way before, and a
      bad timestamp must not be able to cause it.
    */
    const decision = pacingDecision(NOW + MAX_PRESENTATION_LEAD_NS + MS, NOW)
    expect(decision.latch).toBe(true)
    expect(decision.rejectedSchedule).toBe(true)
  })

  it('treats an overdue frame as due, not as an error', () => {
    const decision = pacingDecision(NOW - 100 * MS, NOW)
    expect(decision.latch).toBe(true)
    expect(decision.rejectedSchedule).toBe(false)
  })
})

describe('the lead limit', () => {
  it('matches the literal the worklet actually uses', () => {
    /*
      The default parameter cannot reference the exported constant: worklet
      defaults are evaluated on the UI runtime, where a module binding from
      another file is not in scope, and doing so crashed the process with
      "Property 'MAX_PRESENTATION_LEAD_NS' doesn't exist". So the value is
      written twice, and this is what stops the two drifting apart.
    */
    expect(MAX_PRESENTATION_LEAD_NS).toBe(250e6)
    const justInside = pacingDecision(1_000_000_000 + MAX_PRESENTATION_LEAD_NS, 1_000_000_000)
    expect(justInside.rejectedSchedule).toBe(false)
    const justOutside = pacingDecision(
      1_000_000_000 + MAX_PRESENTATION_LEAD_NS + 1,
      1_000_000_000,
    )
    expect(justOutside.rejectedSchedule).toBe(true)
  })
})

describe('a frame with another queued behind it', () => {
  it('is latched rather than held, because waiting would discard it', () => {
    /*
      `updateTexImage` takes the newest queued buffer and drops the rest, so
      holding a frame that already has a successor does not delay it — it
      deletes it. Measured, this dropped every second frame in a 1x clip: the
      displayed timestamp stepped 66.7 ms where the source runs at 33.3 ms, and
      the picture fell up to 88 ms behind the sound.
    */
    const notDueYet = NOW + 20 * MS
    expect(pacingDecision(notDueYet, NOW, 1).latch).toBe(false)
    expect(pacingDecision(notDueYet, NOW, 2).latch).toBe(true)
    // And it is not a rejected schedule: the due time was believable, it just
    // stopped being reachable.
    expect(pacingDecision(notDueYet, NOW, 2).rejectedSchedule).toBe(false)
  })
})
