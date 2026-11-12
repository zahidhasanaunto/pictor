import { describe, expect, it } from 'vitest'
import { pressMoved, TAP_SLOP } from '../src/composer/tapGesture'

describe('pressMoved', () => {
  it('keeps a still press a tap', () => {
    expect(pressMoved({ x: 100, y: 200 }, { x: 100, y: 200 })).toBe(false)
  })

  it('allows a little finger wobble', () => {
    expect(pressMoved({ x: 100, y: 200 }, { x: 105, y: 205 })).toBe(false)
  })

  it('treats travel past the slop as a drag', () => {
    // the reported release point itself decides; no stale flag from another
    // event can turn this into a dismiss
    expect(pressMoved({ x: 100, y: 200 }, { x: 100 + TAP_SLOP + 0.1, y: 200 })).toBe(true)
  })

  it('measures distance in both axes', () => {
    expect(pressMoved({ x: 100, y: 200 }, { x: 106, y: 206 })).toBe(true)
  })

  it('treats a missing press origin as a tap', () => {
    // Pressable always sends press-in first; if a platform ever does not, the
    // safe default is to finish rather than leave the composer stuck open.
    expect(pressMoved(null, { x: 100, y: 200 })).toBe(false)
  })

  it('never calls a non-finite event a drag', () => {
    expect(pressMoved({ x: Number.NaN, y: 0 }, { x: 100, y: 200 })).toBe(false)
    expect(pressMoved({ x: 0, y: 0 }, { x: Infinity, y: 200 })).toBe(false)
  })
})
