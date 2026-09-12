import { formatMicros } from '@pictor-sdk/video-core'
import { describe, expect, it } from 'vitest'
import {
  IDLE_TRIM,
  PLAYHEAD_Z,
  SELECTED_Z,
  formatMicrosWorklet,
  paintOrder,
  trimHandleShift,
  trimShift,
  trimWidthDelta,
  type TrimVisual,
} from '../src/trimVisual'

/**
 * The UI runtime's copies, checked against the originals.
 *
 * A worklet cannot call into `@pictor-sdk/video-core` — the package has no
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

  it('narrows the dragged clip and slides it, for the start edge', () => {
    const t = trim({ edge: 'start' })
    expect(trimWidthDelta(t, 'b')).toBe(-12)
    // The clip's own body moves with its left edge; the clips after it do not,
    // because its right edge has not moved.
    expect(trimShift(t, 1)).toBe(12)
    expect(trimShift(t, 2)).toBe(0)
  })

  it('moves the followers exactly as far as the dragged right edge, never more', () => {
    for (const edge of ['start', 'end'] as const) {
      for (const deltaPx of [-40, -1, 0, 1, 40]) {
        const t = trim({ edge, deltaPx })
        // The followers track the dragged clip's *right* edge, which is its
        // left plus its width. Any difference between these two is a gap or an
        // overlap that the committed layout will not have.
        const rightEdgeDelta = trimShift(t, 1) + trimWidthDelta(t, 'b')
        expect(trimShift(t, 2)).toBe(rightEdgeDelta)
      }
    }
  })
})

describe('the dragged edge follows the finger', () => {
  const D = 17
  const rect = { x: 100, width: 200 }
  const start = (over: Partial<TrimVisual> = {}): TrimVisual => ({
    ...IDLE_TRIM,
    active: true,
    clipId: 'b',
    index: 1,
    edge: 'start',
    deltaPx: D,
    ...over,
  })
  const end = (over: Partial<TrimVisual> = {}) => start({ edge: 'end', ...over })

  /** The selected clip's painted box under a draft. */
  const body = (t: TrimVisual) => ({
    left: rect.x + trimShift(t, 1),
    width: rect.width + trimWidthDelta(t, 'b'),
  })

  describe('start-edge drag', () => {
    it('moves the left edge by the delta', () => {
      expect(body(start()).left).toBe(rect.x + D)
      expect(body(start({ deltaPx: -D })).left).toBe(rect.x - D)
    })

    it('narrows by the same delta, so the right edge does not move', () => {
      for (const deltaPx of [-40, -1, 0, 1, 40]) {
        const t = start({ deltaPx })
        const box = body(t)
        expect(box.width).toBe(rect.width - deltaPx)
        // The whole point: the opposite edge is visually fixed.
        expect(box.left + box.width).toBe(rect.x + rect.width)
      }
    })

    it('translates the start handle by the delta and leaves the end handle', () => {
      expect(trimHandleShift(start(), 'b', 1, 'start')).toBe(D)
      expect(trimHandleShift(start(), 'b', 1, 'end')).toBe(0)
    })

    it('leaves the following clips alone, because the right edge is fixed', () => {
      expect(trimShift(start(), 2)).toBe(0)
      expect(trimShift(start(), 5)).toBe(0)
    })
  })

  describe('end-edge drag', () => {
    it('leaves the left edge and widens by the delta', () => {
      for (const deltaPx of [-40, 0, 40]) {
        const t = end({ deltaPx })
        expect(body(t).left).toBe(rect.x)
        expect(body(t).width).toBe(rect.width + deltaPx)
      }
    })

    it('translates the end handle by the delta and leaves the start handle', () => {
      expect(trimHandleShift(end(), 'b', 1, 'end')).toBe(D)
      expect(trimHandleShift(end(), 'b', 1, 'start')).toBe(0)
    })

    it('shifts the following clips so the timeline stays packed', () => {
      expect(trimShift(end(), 2)).toBe(D)
      expect(trimShift(end(), 9)).toBe(D)
    })
  })

  it('never moves an earlier clip, on either edge', () => {
    for (const t of [start(), end(), start({ deltaPx: -D }), end({ deltaPx: -D })]) {
      expect(trimShift(t, 0)).toBe(0)
    }
  })

  it('returns every rect and handle to its origin through reversals', () => {
    for (const edge of ['start', 'end'] as const) {
      const path = [-30, 12, -45, 60, 0]
      let last = start({ edge, deltaPx: 0 })
      for (const deltaPx of path) last = start({ edge, deltaPx })
      expect(body(last)).toEqual({ left: rect.x, width: rect.width })
      expect(trimHandleShift(last, 'b', 1, 'start')).toBe(0)
      expect(trimHandleShift(last, 'b', 1, 'end')).toBe(0)
      expect(trimShift(last, 2)).toBe(0)
    }
  })

  it('cannot invert the width or swap the handles at the clamp', () => {
    // The delta reaching the renderer is already clamped, so the widest a draft
    // can be is the whole clip: a body that crossed itself would mean the clamp
    // had been recomputed here, which it must never be.
    for (const edge of ['start', 'end'] as const) {
      for (const deltaPx of [-rect.width, rect.width]) {
        const t = start({ edge, deltaPx })
        const box = body(t)
        expect(box.width).toBeGreaterThanOrEqual(0)
        expect(box.left).toBeLessThanOrEqual(box.left + box.width)
      }
    }
  })
})

describe('paint order', () => {
  const clips = ['a', 'b', 'c', 'd']

  it('paints the selected clip after every unselected one', () => {
    expect(paintOrder(clips, (id) => id === 'b')).toEqual(['a', 'c', 'd', 'b'])
    expect(paintOrder(clips, (id) => id === 'a')).toEqual(['b', 'c', 'd', 'a'])
    expect(paintOrder(clips, (id) => id === 'd')).toEqual(['a', 'b', 'c', 'd'])
  })

  it('keeps the unselected clips in timeline order underneath', () => {
    expect(paintOrder(clips, (id) => id === 'c')).toEqual(['a', 'b', 'd', 'c'])
  })

  it('changes nothing when there is no selection', () => {
    expect(paintOrder(clips, () => false)).toEqual(clips)
  })

  it('does not change committed geometry, only order', () => {
    const withSel = paintOrder(clips, (id) => id === 'b')
    const without = paintOrder(clips, () => false)
    expect([...withSel].sort()).toEqual([...without].sort())
  })

  it('puts the selection above the clips and the playhead above the selection', () => {
    expect(SELECTED_Z).toBeGreaterThan(0)
    expect(PLAYHEAD_Z).toBeGreaterThan(SELECTED_Z)
  })
})
