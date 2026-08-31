import { describe, expect, it } from 'vitest'
import {
  MAX_SPEED,
  MIN_SPEED,
  SPEED_DETENTS,
  UNITY_FRACTION,
  formatSpeed,
  fractionAtSpeed,
  speedAtFraction,
} from '../src/speedCurve'

/**
 * The five points measured on the device.
 *
 * Track ran 150–790 px, so a thumb at x becomes (x − 150) / 640. The tolerance
 * is deliberately loose: this curve is an approximation of five samples, not a
 * recovery of the reference's own function, and a tight tolerance here would be
 * claiming otherwise.
 */
const MEASURED = [
  { x: 150, speed: 0.1 },
  { x: 350, speed: 1.0 },
  { x: 493, speed: 1.9 },
  { x: 639, speed: 4.8 },
  { x: 790, speed: 10.0 },
]
const fractionOf = (x: number) => (x - 150) / 640

describe('the curve reproduces what was measured', () => {
  it.each(MEASURED)('is within 15% at x=$x ($speed×)', ({ x, speed }) => {
    const got = speedAtFraction(fractionOf(x))
    expect(Math.abs(got - speed) / speed).toBeLessThan(0.15)
  })

  it('puts 1× where the device put it, not in the middle', () => {
    expect(speedAtFraction(UNITY_FRACTION)).toBeCloseTo(1, 6)
    expect(UNITY_FRACTION).not.toBeCloseTo(0.5, 2)
  })

  it('hits both extremes exactly', () => {
    expect(speedAtFraction(0)).toBeCloseTo(MIN_SPEED, 6)
    expect(speedAtFraction(1)).toBeCloseTo(MAX_SPEED, 6)
  })
})

describe('control is finer near 1× than a linear slider', () => {
  it('gives a decade above 1× more travel than a decade below', () => {
    // Measured: 200 px covered 0.1→1.0 and 440 px covered 1.0→10.0. The two
    // sides genuinely differ, which is what makes the curve piecewise rather
    // than one logarithm.
    const below = fractionAtSpeed(1) - fractionAtSpeed(0.1)
    const above = fractionAtSpeed(10) - fractionAtSpeed(1)
    expect(above).toBeGreaterThan(below)
  })

  it('is uniform per doubling above 1×, being logarithmic there', () => {
    // Worth pinning rather than assuming otherwise: 1→2 and 5→10 cost the same
    // travel. An earlier version of this test asserted the opposite and failed,
    // which is exactly what a test is for.
    const oneToTwo = fractionAtSpeed(2) - fractionAtSpeed(1)
    const fiveToTen = fractionAtSpeed(10) - fractionAtSpeed(5)
    expect(oneToTwo).toBeCloseTo(fiveToTen, 10)
  })

  it('devotes far more of the track to ordinary speeds than linear would', () => {
    // This is the property that matters. On a linear slider 2× sits 19% along;
    // here it is past halfway, so the speeds people actually choose get most of
    // the thumb's travel.
    const linearAtTwo = (2 - 0.1) / (10 - 0.1)
    expect(fractionAtSpeed(2)).toBeGreaterThan(linearAtTwo * 2)
  })

  it('never reverses: more fraction is always more speed', () => {
    let previous = -Infinity
    for (let f = 0; f <= 1.0001; f += 0.01) {
      const speed = speedAtFraction(f)
      expect(speed).toBeGreaterThan(previous)
      previous = speed
    }
  })
})

describe('fraction and speed are inverses', () => {
  it('round-trips every speed', () => {
    for (const speed of [0.1, 0.25, 0.5, 1, 1.9, 2, 4.8, 5, 10]) {
      expect(speedAtFraction(fractionAtSpeed(speed))).toBeCloseTo(speed, 6)
    }
  })

  it('round-trips every fraction', () => {
    for (let f = 0; f <= 1.0001; f += 0.05) {
      expect(fractionAtSpeed(speedAtFraction(f))).toBeCloseTo(Math.min(f, 1), 6)
    }
  })

  it('places each detent where the slider really produces it', () => {
    // A 2× dot drawn anywhere else would be a lie the user could catch by
    // dragging to it and reading 2.2×.
    for (const detent of SPEED_DETENTS) {
      expect(speedAtFraction(fractionAtSpeed(detent))).toBeCloseTo(detent, 6)
    }
  })
})

describe('nothing snaps or rounds', () => {
  it('returns the value between two detents, not the nearer detent', () => {
    // The reference reports 1.9× and means it. Rounding to 2 would be snapping
    // under another name.
    const f = fractionAtSpeed(1.9)
    expect(speedAtFraction(f)).toBeCloseTo(1.9, 6)
    expect(speedAtFraction(f)).not.toBeCloseTo(2, 2)
  })

  it('moves continuously across a detent', () => {
    // Stepping through 2× must produce a smooth run of values with no jump and
    // no repeated value where a magnet would hold the thumb.
    const at2 = fractionAtSpeed(2)
    const values = [-0.02, -0.01, 0, 0.01, 0.02].map((d) => speedAtFraction(at2 + d))
    for (let i = 1; i < values.length; i++) {
      expect(values[i]).toBeGreaterThan(values[i - 1]!)
    }
    expect(values.filter((v) => Math.abs(v - 2) < 1e-9)).toHaveLength(1)
  })

  it('clamps past the ends rather than extrapolating', () => {
    expect(speedAtFraction(-5)).toBeCloseTo(MIN_SPEED, 6)
    expect(speedAtFraction(5)).toBeCloseTo(MAX_SPEED, 6)
    expect(fractionAtSpeed(0.001)).toBe(0)
    expect(fractionAtSpeed(1000)).toBe(1)
  })

  it('rounds for display only', () => {
    // The label says 1.9x; the stored speed keeps its precision.
    expect(formatSpeed(1.94)).toBe('1.9x')
    expect(formatSpeed(1)).toBe('1.0x')
    expect(formatSpeed(10)).toBe('10.0x')
  })
})
