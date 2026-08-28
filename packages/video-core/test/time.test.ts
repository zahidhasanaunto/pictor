import { describe, expect, it } from 'vitest'
import {
  clampMicros,
  formatMicros,
  frameToMicros,
  isDuration,
  isMicros,
  microsToFrame,
  microsToSeconds,
  secondsToMicros,
  MAX_TIMELINE_MICROS,
  MICROS_PER_SECOND,
} from '../src'

describe('time is integer microseconds', () => {
  it('rejects a fractional microsecond outright', () => {
    // Not "nearly right": a fraction here is the first step of the drift the
    // whole module exists to prevent, so it fails at the boundary.
    expect(isMicros(1.5)).toBe(false)
    expect(isMicros(Number.NaN)).toBe(false)
    expect(isMicros(Infinity)).toBe(false)
    expect(isMicros('1000' as unknown)).toBe(false)
    expect(isMicros(1_000)).toBe(true)
    expect(isMicros(-1_000)).toBe(true)
  })

  it('bounds a duration to non-negative and sane', () => {
    expect(isDuration(-1)).toBe(false)
    expect(isDuration(0)).toBe(true)
    expect(isDuration(MAX_TIMELINE_MICROS)).toBe(true)
    expect(isDuration(MAX_TIMELINE_MICROS + 1)).toBe(false)
  })
})

describe('conversion happens once, at the boundary', () => {
  it('rounds seconds to microseconds', () => {
    expect(secondsToMicros(1)).toBe(MICROS_PER_SECOND)
    expect(secondsToMicros(0.1)).toBe(100_000)
    expect(secondsToMicros(1 / 3)).toBe(333_333)
    expect(secondsToMicros(Number.NaN)).toBe(0)
  })

  it('does not accumulate error the way repeated seconds arithmetic does', () => {
    // The motivating case: 0.1 + 0.2 !== 0.3 in binary floating point, and a
    // timeline adds durations thousands of times.
    let seconds = 0
    let micros = 0
    for (let i = 0; i < 10_000; i++) {
      seconds += 0.1
      micros += secondsToMicros(0.1)
    }
    expect(micros).toBe(1_000 * MICROS_PER_SECOND)
    expect(microsToSeconds(micros)).toBe(1000)
    expect(seconds).not.toBe(1000) // …whereas the float total has drifted
  })
})

describe('frame positions are computed, never accumulated', () => {
  it('places a frame exactly at any index', () => {
    expect(frameToMicros(0, 30)).toBe(0)
    expect(frameToMicros(30, 30)).toBe(MICROS_PER_SECOND)
    expect(frameToMicros(1, 30)).toBe(33_333)
  })

  it('stays exact far into a 29.97 timeline', () => {
    // Adding a frame duration 30000 times would be a second adrift by here.
    const index = 30_000
    const computed = frameToMicros(index, 30_000 / 1_001)
    expect(computed).toBe(Math.round((index * MICROS_PER_SECOND * 1_001) / 30_000))
    expect(Math.abs(microsToSeconds(computed) - 1001)).toBeLessThan(0.001)
  })

  it('maps back to the containing frame', () => {
    expect(microsToFrame(0, 30)).toBe(0)
    expect(microsToFrame(33_332, 30)).toBe(0)
    expect(microsToFrame(33_334, 30)).toBe(1)
    expect(microsToFrame(MICROS_PER_SECOND, 30)).toBe(30)
  })

  it('refuses a nonsensical frame rate rather than dividing by zero', () => {
    expect(frameToMicros(10, 0)).toBe(0)
    expect(frameToMicros(10, -30)).toBe(0)
    expect(microsToFrame(1000, 0)).toBe(0)
  })
})

describe('clampMicros', () => {
  it('constrains and integerizes', () => {
    expect(clampMicros(5.6, 0, 10)).toBe(6)
    expect(clampMicros(-5, 0, 10)).toBe(0)
    expect(clampMicros(50, 0, 10)).toBe(10)
    expect(clampMicros(Number.NaN, 3, 10)).toBe(3)
  })
})

describe('formatMicros is for display only', () => {
  it('renders minutes, seconds and milliseconds', () => {
    expect(formatMicros(0)).toBe('0:00.000')
    expect(formatMicros(90 * MICROS_PER_SECOND + 250_000)).toBe('1:30.250')
    expect(formatMicros(-1 * MICROS_PER_SECOND)).toBe('-0:01.000')
  })
})
