import { formatMicros } from '@pictor/video-core'
import { describe, expect, it } from 'vitest'
import {
  IDLE_TRIM,
  formatMicrosWorklet,
  trimShift,
  trimWidthDelta,
  type TrimVisual,
} from '../src/trimVisual'

/**
 * The UI runtime's copies, checked against the originals.
 *
 * A worklet cannot call into `@pictor/video-core` — the package has no
 * Reanimated dependency and must not gain one — so the badge's formatter is a
 * twin. Measured on a Pixel 7 before it existed: calling the original from an
 * animated prop crashed the process with "Object is not a function".
 *
 * A twin is a second chance to be wrong, so it is compared rather than trusted.
 */
describe('formatMicrosWorklet', () => {
  it('matches formatMicros across a grid', () => {
    const cases: number[] = [0, 1, 999, 1_000, 1_001, 59_999_999, 60_000_000, 61_234_567]
    for (let us = 0; us < 3_600_000_000; us += 7_777_777) cases.push(us)
    for (const us of cases) {
      expect(formatMicrosWorklet(us)).toBe(formatMicros(us))
      expect(formatMicrosWorklet(-us)).toBe(formatMicros(-us))
    }
  })

  it('pads the way the original does at every boundary', () => {
    for (const us of [1_000, 10_000, 100_000, 9_000_000, 10_000_000]) {
      expect(formatMicrosWorklet(us)).toBe(formatMicros(us))
    }
  })
})

describe('draft geometry', () => {
  const trim = (over: Partial<TrimVisual> = {}): TrimVisual => ({
    ...IDLE_TRIM,
    active: true,
    clipId: 'b',
    index: 1,
    edge: 'end',
    deltaPx: 12,
    ...over,
  })

  it('moves nothing when no trim is running', () => {
    expect(trimWidthDelta(IDLE_TRIM, 'b')).toBe(0)
    expect(trimShift(IDLE_TRIM, 5)).toBe(0)
  })

  it('widens the dragged clip and slides only the ones after it', () => {
    const t = trim()
    expect(trimWidthDelta(t, 'b')).toBe(12)
    expect(trimWidthDelta(t, 'a')).toBe(0)
    expect(trimShift(t, 0)).toBe(0)
    expect(trimShift(t, 1)).toBe(0)
    expect(trimShift(t, 2)).toBe(12)
  })

  it('inverts both for the start edge, whose clip is pinned on the left', () => {
    const t = trim({ edge: 'start' })
    expect(trimWidthDelta(t, 'b')).toBe(-12)
    expect(trimShift(t, 2)).toBe(-12)
  })

  it('keeps the clip and the clips after it consistent, so no gap opens', () => {
    for (const edge of ['start', 'end'] as const) {
      for (const deltaPx of [-40, -1, 0, 1, 40]) {
        const t = trim({ edge, deltaPx })
        // Whatever the dragged clip's width does, its followers do the same:
        // any difference between these two is a visible gap or overlap.
        expect(trimShift(t, 2)).toBe(trimWidthDelta(t, 'b'))
      }
    }
  })
})
