import { describe, expect, it } from 'vitest'
import {
  beginOwnership,
  commitOwnership,
  documentChanged,
  IDLE_OWNERSHIP,
} from '../src/gestures/transformOwnership'

const FIT = { x: 0.5, y: 0.5, scale: 1, rotation: 0 }
const MOVED = { x: 0.63, y: 0.5, scale: 1.21, rotation: 0.08 }
const ELSEWHERE = { x: 0.2, y: 0.4, scale: 2, rotation: 0 }

describe('transform ownership', () => {
  it('reseeds from the document when nothing owns the transform', () => {
    expect(documentChanged(IDLE_OWNERSHIP, FIT).reseed).toBe(true)
  })

  it('does not reseed while a gesture is running', () => {
    const s = beginOwnership()
    expect(documentChanged(s, FIT)).toEqual({ state: s, reseed: false })
  })

  it('holds ownership from commit until the document reports the value back', () => {
    const s = commitOwnership(MOVED, true, FIT)
    expect(s.owning).toBe(true)
    expect(s.pending).toEqual(MOVED)

    // a render before the dispatch lands must not reseed from the stale value —
    // this is the one-frame flash
    const early = documentChanged(s, FIT)
    expect(early.reseed).toBe(false)

    // the document catches up: ownership ends, and `live` is already correct
    const settled = documentChanged(s, MOVED)
    expect(settled).toEqual({ state: IDLE_OWNERSHIP, reseed: false })
  })

  it('a commit that changed nothing releases ownership immediately', () => {
    const s = commitOwnership(FIT, false)
    expect(s).toEqual(IDLE_OWNERSHIP)
    expect(documentChanged(s, FIT).reseed).toBe(true)
  })

  it('an outside change during a pending commit wins and reseeds', () => {
    // undo landing between our dispatch and its render
    const s = commitOwnership(MOVED, true, FIT)
    const out = documentChanged(s, ELSEWHERE)
    expect(out).toEqual({ state: IDLE_OWNERSHIP, reseed: true })
  })

  it('tolerates a missing layer', () => {
    expect(documentChanged(IDLE_OWNERSHIP, undefined).reseed).toBe(false)
    expect(documentChanged(beginOwnership(), undefined).reseed).toBe(false)
  })

  it('matches the committed value within floating-point tolerance', () => {
    const s = commitOwnership(MOVED, true, FIT)
    const rounded = { ...MOVED, x: MOVED.x + 1e-12 }
    expect(documentChanged(s, rounded)).toEqual({ state: IDLE_OWNERSHIP, reseed: false })
  })

  it('a full gesture cycle returns to idle exactly once', () => {
    const during = documentChanged(beginOwnership(), FIT) // renders mid-gesture
    expect(during.reseed).toBe(false)
    const pending = commitOwnership(MOVED, true, FIT)
    // several renders may pass before the dispatch shows up
    expect(documentChanged(pending, FIT).reseed).toBe(false)
    expect(documentChanged(pending, FIT).reseed).toBe(false)
    const s = documentChanged(pending, MOVED).state
    expect(s).toEqual(IDLE_OWNERSHIP)
    // and the next outside change reseeds normally
    expect(documentChanged(s, FIT).reseed).toBe(true)
  })
})
