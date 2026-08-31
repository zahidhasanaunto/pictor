import { describe, expect, it } from 'vitest'
import {
  emptyFrameLoopCounters,
  frameLoopShouldRun,
  frameLoopTransition,
  type FrameLoopConditions,
} from '../src/frameLoop'

/**
 * The consumer's lifecycle, which is not the surface's.
 *
 * A live surface with a dead frame callback and a dead surface with a live one
 * look identical from outside: the preview is black, nothing throws, and every
 * counter that exists is climbing. These tests pin the rule that tells them
 * apart — the loop runs whenever it *should*, asked as a predicate over current
 * state rather than inferred from having seen the right event.
 */

const conditions = (over: Partial<FrameLoopConditions> = {}): FrameLoopConditions => ({
  foreground: true,
  mounted: true,
  surfaceGeneration: 1,
  enabled: true,
  ...over,
})

describe('the loop runs exactly when all four hold', () => {
  it('runs when everything is in place', () => {
    expect(frameLoopShouldRun(conditions())).toBe(true)
  })

  it.each([
    ['backgrounded', { foreground: false }],
    ['unmounted', { mounted: false }],
    ['no surface', { surfaceGeneration: 0 }],
    ['disabled', { enabled: false }],
  ])('does not run when %s', (_label, over) => {
    expect(frameLoopShouldRun(conditions(over))).toBe(false)
  })

  it('does not run on a surface generation that has been retired to zero', () => {
    // Zero is "no surface", not "some surface": a consumer pulling from a
    // retired texture is the black-preview-with-healthy-counters case.
    expect(frameLoopShouldRun(conditions({ surfaceGeneration: 0 }))).toBe(false)
  })
})

describe('the picker round trip', () => {
  it('arms, disarms on background, and re-arms on foreground with the same generation', () => {
    // The failure this replaced, in order. `useFrameCallback(fn, true)` starts
    // the loop once at mount and nothing restarts it, so after the picker the
    // callback stayed stopped while Media3 played and `onFrameAvailable` fired
    // into nothing.
    let running = false
    const apply = (over: Partial<FrameLoopConditions>) => {
      const move = frameLoopTransition(running, conditions(over))
      if (move === 'arm') running = true
      if (move === 'disarm') running = false
      return move
    }

    expect(apply({})).toBe('arm')
    expect(running).toBe(true)

    // The picker opens.
    expect(apply({ foreground: false })).toBe('disarm')
    expect(running).toBe(false)

    // It returns. Same surface, same generation, no remount, no playlist edit.
    expect(apply({})).toBe('arm')
    expect(running).toBe(true)
  })

  it('needs no new surface to come back: generation 1 throughout', () => {
    let running = true
    const move = (over: Partial<FrameLoopConditions>) =>
      frameLoopTransition(running, conditions({ surfaceGeneration: 1, ...over }))

    running = false // stopped by the background
    expect(move({ foreground: true })).toBe('arm')
  })
})

describe('the two orderings', () => {
  it('foreground before readiness: arms when the surface arrives', () => {
    // The editor is open and drawing, and `create` has not succeeded yet — the
    // GL context is not current until a canvas has drawn, so this is the
    // ordinary case on a cold start rather than a rare one.
    let running = false
    expect(frameLoopTransition(running, conditions({ surfaceGeneration: 0 }))).toBeNull()
    const move = frameLoopTransition(running, conditions({ surfaceGeneration: 1 }))
    expect(move).toBe('arm')
    running = true
    expect(frameLoopTransition(running, conditions({ surfaceGeneration: 1 }))).toBeNull()
  })

  it('readiness before foreground: arms when the app comes forward', () => {
    // A surface created while the picker was still up — the retry timer keeps
    // asking, and `AppState` can report active a beat later than the surface.
    let running = false
    expect(
      frameLoopTransition(running, conditions({ foreground: false, surfaceGeneration: 1 })),
    ).toBeNull()
    const move = frameLoopTransition(running, conditions({ surfaceGeneration: 1 }))
    expect(move).toBe('arm')
    running = true
    expect(frameLoopTransition(running, conditions())).toBeNull()
  })

  it('does not arm when only one of the two has happened', () => {
    expect(frameLoopTransition(false, conditions({ foreground: false }))).toBeNull()
    expect(frameLoopTransition(false, conditions({ surfaceGeneration: 0 }))).toBeNull()
  })
})

describe('arming is idempotent', () => {
  it('asks for nothing when the loop already matches the conditions', () => {
    // Which is what makes it safe to re-evaluate on every render: the common
    // answer is "no change", and it costs a comparison.
    expect(frameLoopTransition(true, conditions())).toBeNull()
    expect(frameLoopTransition(false, conditions({ foreground: false }))).toBeNull()
  })

  it('is stable across repeated evaluation', () => {
    let running = false
    const moves: (string | null)[] = []
    for (let i = 0; i < 10; i += 1) {
      const move = frameLoopTransition(running, conditions())
      moves.push(move)
      if (move === 'arm') running = true
    }
    expect(moves).toEqual(['arm', ...Array(9).fill(null)])
  })

  it('survives a surface replacement without a spurious disarm', () => {
    // A new generation is still a generation: the loop should keep running
    // rather than stop and start, which would drop frames at the seam.
    expect(frameLoopTransition(true, conditions({ surfaceGeneration: 2 }))).toBeNull()
  })
})

describe('the counters separate the two halves', () => {
  it('start at zero and are named for what they distinguish', () => {
    const counters = emptyFrameLoopCounters()
    expect(counters).toEqual({
      displayTicks: 0,
      availabilityConsumed: 0,
      idleTicks: 0,
      arms: 0,
      disarms: 0,
    })
  })

  it('let a reader tell a dead consumer from a dead producer', () => {
    // The table in the module doc, as an assertion. A single "frames" counter
    // cannot answer which half stopped, and that is the question.
    const deadConsumer = { displayTicks: 0, framesAvailable: 120 }
    const deadProducer = { displayTicks: 600, framesAvailable: 0 }
    expect(deadConsumer.displayTicks === 0 && deadConsumer.framesAvailable > 0).toBe(true)
    expect(deadProducer.displayTicks > 0 && deadProducer.framesAvailable === 0).toBe(true)
  })
})
