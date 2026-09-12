import { describe, expect, it } from 'vitest'
import { usToPx } from '@pictor-sdk/video-core'
import {
  MAX_AHEAD_MS,
  advancePlayhead,
  type PlayheadAnchor,
} from '../src/useAnimatedPlayhead'

const anchor = (over: Partial<PlayheadAnchor> = {}): PlayheadAnchor => ({
  projectUs: 5_000_000,
  atMs: 1000,
  rate: 1,
  playing: true,
  ...over,
})

describe('advancePlayhead', () => {
  it('holds still when the player is paused', () => {
    // The whole point of the anchor carrying `playing`: a paused player that is
    // sampled once must not keep counting for the rest of the session.
    expect(advancePlayhead(anchor({ playing: false }), 9_999_999, 60_000_000)).toBe(5_000_000)
  })

  it('advances in real time at 1x', () => {
    expect(advancePlayhead(anchor(), 1100, 60_000_000)).toBe(5_100_000)
  })

  it('advances at the composed rate', () => {
    expect(advancePlayhead(anchor({ rate: 2 }), 1100, 60_000_000)).toBe(5_200_000)
    expect(advancePlayhead(anchor({ rate: 0.5 }), 1100, 60_000_000)).toBe(5_050_000)
  })

  it('refuses to run more than one sample interval ahead', () => {
    // A stalled JS thread stops re-anchoring. The playhead freezing is a visible
    // symptom; a playhead that sails on for ten seconds looks like working
    // playback and is a lie about where the video is.
    const stalled = advancePlayhead(anchor(), 1000 + 10_000, 60_000_000)
    expect(stalled).toBe(5_000_000 + MAX_AHEAD_MS * 1000)
  })

  it('caps the advance in rate-scaled time, not wall time', () => {
    const fast = advancePlayhead(anchor({ rate: 4 }), 1000 + 10_000, 60_000_000)
    expect(fast).toBe(5_000_000 + MAX_AHEAD_MS * 1000 * 4)
  })

  it('never leaves the timeline', () => {
    expect(advancePlayhead(anchor({ projectUs: -10 }), 1000, 60_000_000)).toBe(0)
    expect(advancePlayhead(anchor({ projectUs: 5_999_000 }), 1100, 6_000_000)).toBe(6_000_000)
  })

  it('does not go backwards when a frame arrives before its anchor', () => {
    // Clocks read on two threads can cross by a millisecond. Reading that as
    // negative elapsed time would make the playhead jitter backwards.
    expect(advancePlayhead(anchor(), 990, 60_000_000)).toBe(5_000_000)
  })
})

describe('the animated track offset matches usToPx', () => {
  // `VideoCenteredTimeline`'s worklet cannot call `usToPx` across the package
  // boundary, so it writes the expression out. These are the values that would
  // silently diverge if one of the two were ever changed alone.
  const inline = (timeUs: number, pxPerSecond: number) => (timeUs * pxPerSecond) / 1_000_000

  it.each([
    [0, 40],
    [7_000_000, 40],
    [1_234_567, 40],
    [60_000_000, 12.5],
    [999_999, 97],
  ])('agrees at %i us, %f px/s', (timeUs, pxPerSecond) => {
    expect(inline(timeUs, pxPerSecond)).toBe(
      usToPx(timeUs, { pxPerSecond, widthPx: 411, scrollPx: 0 }),
    )
  })

  it('keeps whole seconds whole', () => {
    // The reason the expression multiplies before dividing: the other order
    // returns 7.000000000000001 and the playhead lands a subpixel off centre.
    expect(inline(7_000_000, 1)).toBe(7)
  })
})

describe('advancePlayhead is callable from the JS thread', () => {
  it('has no worklet callees', () => {
    // The regression this pins: `advancePlayhead` used to delegate its clamping
    // to a module-local `'worklet'` helper. On the UI runtime that worked; on
    // the JS thread the helper was undefined, and the first thing React did —
    // ask where the playhead was, to commit it to the store — threw
    // "undefined is not a function" before the editor drew anything.
    expect(advancePlayhead.toString()).not.toMatch(/\bclamp\s*\(/)
  })
})
