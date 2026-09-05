import { describe, expect, it } from 'vitest'
import {
  RECOVERY_GRACE_MS,
  classifyStall,
  shouldRecover,
  type RecoverySample,
} from '../src/surfaceRecovery'

/**
 * Telling a black picture from a paused one.
 *
 * The failure this guards against reports nothing: audio plays, the clock
 * advances, no error is raised, and the surface shows black. The player is
 * behaving correctly — it is rendering into something nobody is watching — so
 * the only evidence is in the counters.
 */

const base: RecoverySample = {
  atMs: 0,
  positionUs: 0,
  framesOffered: 0,
  framesAvailable: 0,
  framesLatched: 0,
  framesRejected: 0,
  pendingGeneration: 7,
  consumerGeneration: 7,
}

const after = (over: Partial<RecoverySample>): RecoverySample => ({
  ...base,
  atMs: base.atMs + RECOVERY_GRACE_MS,
  positionUs: 1_000_000,
  ...over,
})

describe('classifying the branch', () => {
  it('says nothing is wrong when the clock is not moving', () => {
    // A paused editor: no frames, no progress, no fault.
    expect(classifyStall(base, after({ positionUs: 0 }))).toBeNull()
  })

  it('calls a generation disagreement a handshake failure', () => {
    expect(classifyStall(base, after({ pendingGeneration: 8 }))).toBe('handshake')
    // Rejections say the same thing from the other side: frames announced for
    // a surface that has already been retired.
    expect(classifyStall(base, after({ framesRejected: 3 }))).toBe('handshake')
  })

  it('prefers handshake even when frames look like they are flowing', () => {
    const now = after({
      pendingGeneration: 9,
      framesAvailable: 10,
      framesLatched: 10,
    })
    // Every other counter describes a surface nobody is watching, so the
    // disagreement is the finding.
    expect(classifyStall(base, now)).toBe('handshake')
  })

  it('calls frames arriving but not taken a consumer failure', () => {
    const now = after({ framesOffered: 30, framesAvailable: 30, framesLatched: 0 })
    expect(classifyStall(base, now)).toBe('consumer')
  })

  it('calls nothing reaching the surface an attachment failure', () => {
    // The decoder is announcing, the surface never hears about it.
    expect(classifyStall(base, after({ framesOffered: 30 }))).toBe('attachment')
    // Or nothing at all is announced.
    expect(classifyStall(base, after({}))).toBe('attachment')
  })

  it('calls latched-but-wrong a resource problem, not a surface one', () => {
    const now = after({ framesOffered: 30, framesAvailable: 30, framesLatched: 30 })
    expect(classifyStall(base, now)).toBe('resource')
  })
})

describe('deciding to recover', () => {
  it('waits out the grace period', () => {
    const early = { ...after({ framesOffered: 30 }), atMs: RECOVERY_GRACE_MS - 1 }
    expect(classifyStall(base, early)).toBe('attachment')
    // The same fault, too soon to act on: a surface is still being rebuilt.
    expect(shouldRecover(base, early)).toBe(false)
    expect(shouldRecover(base, after({ framesOffered: 30 }))).toBe(true)
  })

  it('recovers the three faults a handshake can fix', () => {
    expect(shouldRecover(base, after({ pendingGeneration: 8 }))).toBe(true)
    expect(shouldRecover(base, after({ framesAvailable: 9 }))).toBe(true)
    expect(shouldRecover(base, after({ framesOffered: 9 }))).toBe(true)
  })

  it('never recovers a picture that is being delivered', () => {
    const now = after({ framesOffered: 30, framesAvailable: 30, framesLatched: 30 })
    // Frames are latching. Re-running the handshake would blank a working
    // picture on a timer, and would not touch whatever is actually wrong.
    expect(shouldRecover(base, now)).toBe(false)
  })

  it('never recovers a paused editor, however long it sits there', () => {
    const idle = { ...base, atMs: RECOVERY_GRACE_MS * 100 }
    expect(shouldRecover(base, idle)).toBe(false)
  })

  it('is not fooled by audio advancing on its own', () => {
    // The exact reported shape: the clock moves, nothing is drawn. This is the
    // case that must never be left to look like success.
    const audioOnly = after({ positionUs: 5_000_000, framesOffered: 150 })
    expect(classifyStall(base, audioOnly)).toBe('attachment')
    expect(shouldRecover(base, audioOnly)).toBe(true)
  })
})
