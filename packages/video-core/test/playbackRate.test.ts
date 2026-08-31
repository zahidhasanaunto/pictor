import { describe, expect, it } from 'vitest'
import {
  MAX_PLAYBACK_RATE,
  MIN_PLAYBACK_RATE,
  availablePreviewRates,
  composeRate,
} from '../src/playbackRate'

const PREVIEW_RATES = [0.5, 1, 2]

describe('composeRate', () => {
  it('multiplies the two, because they are different things', () => {
    // A clip stored at 2x, previewed at 2x, plays at 4x. The timeline already
    // accounts for the clip speed; the preview rate is a viewing choice on top.
    expect(composeRate(2, 2).rate).toBe(4)
    expect(composeRate(0.5, 0.5).rate).toBe(0.25)
    expect(composeRate(1, 1).rate).toBe(1)
  })

  it('clamps and says so, rather than clamping silently', () => {
    // Silent clamping is the dangerous case: the picture advances at one rate
    // while the timeline counts at another, which reads as a broken clock.
    const fast = composeRate(10, 2)
    expect(fast.requested).toBe(20)
    expect(fast.rate).toBe(MAX_PLAYBACK_RATE)
    expect(fast.constrained).toBe(true)

    const slow = composeRate(0.1, 0.5)
    expect(slow.requested).toBeCloseTo(0.05, 6)
    expect(slow.rate).toBe(MIN_PLAYBACK_RATE)
    expect(slow.constrained).toBe(true)
  })

  it('reports the extremes as unconstrained when they land exactly', () => {
    expect(composeRate(10, 1).constrained).toBe(false)
    expect(composeRate(0.1, 1).constrained).toBe(false)
  })

  it('falls back to 1 rather than propagating a bad number', () => {
    // A zero rate stops playback in a way nobody asked for, and NaN reaches a
    // decoder as undefined behaviour.
    for (const bad of [0, -2, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(composeRate(bad, 1).rate).toBe(1)
      expect(composeRate(1, bad).rate).toBe(1)
    }
  })
})

describe('availablePreviewRates', () => {
  it('offers everything at normal speed', () => {
    expect(availablePreviewRates(1, PREVIEW_RATES)).toEqual([0.5, 1, 2])
  })

  it('drops the rate a fast clip cannot compose with', () => {
    // Saying so up front beats accepting the tap and quietly doing something
    // else — the user learns the limit from the control, not from the picture.
    expect(availablePreviewRates(10, PREVIEW_RATES)).toEqual([0.5, 1])
    expect(availablePreviewRates(6, PREVIEW_RATES)).toEqual([0.5, 1])
  })

  it('drops the rate a very slow clip cannot compose with', () => {
    expect(availablePreviewRates(0.1, PREVIEW_RATES)).toEqual([1, 2])
  })

  it('always leaves 1x, whatever the clip speed', () => {
    // The clip's own speed is by definition inside the range, so previewing at
    // 1x is always possible and the user is never left with nothing.
    for (const speed of [0.1, 0.5, 1, 5, 10]) {
      expect(availablePreviewRates(speed, PREVIEW_RATES)).toContain(1)
    }
  })
})
