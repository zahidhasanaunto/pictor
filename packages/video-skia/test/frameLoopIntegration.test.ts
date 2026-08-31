import { describe, expect, it } from 'vitest'
import { frameLoopShouldRun } from '../src/frameLoop'

/**
 * The chain, end to end: listener → pending → display tick → latch → coalesce.
 *
 * `FramePendingTest` proves the counter arithmetic on the JVM. It cannot prove
 * that the frame loop *consults* that counter — a consumer that mirrored
 * availability into a JS boolean, or kept its own idea of it, would pass every
 * one of those tests and still show a black preview. This drives the tick logic
 * against a producer whose arithmetic is the same as the real one, so the two
 * halves are joined.
 *
 * The invariant under test: **while active, a tick that finds `pending` true
 * must attempt exactly one latch, and cannot increment a generic idle count.**
 */

/**
 * The producer, with `FramePending`'s arithmetic.
 *
 * Two monotonic counters and a generation, mirroring
 * `FramePending.kt` — availability is `available > consumed`, a successful latch
 * coalesces to the newest, a failure moves nothing, and only retirement
 * discards.
 */
function producer() {
  let generation = 1
  let available = 0
  let consumed = 0
  let rejected = 0
  /** Whether the next `updateTexImage` will actually take a buffer. */
  let latchWillSucceed = true

  return {
    get generation() {
      return generation
    },
    get depth() {
      return Math.max(0, available - consumed)
    },
    get rejected() {
      return rejected
    },
    /** `onFrameAvailable`, tagged with the generation resolved at callback time. */
    onFrameAvailable(forGeneration: number = generation) {
      if (forGeneration !== generation || forGeneration === 0) {
        rejected += 1
        return
      }
      available += 1
    },
    retire() {
      generation = 0
      available = 0
      consumed = 0
    },
    replace() {
      generation += 1
      available = 0
      consumed = 0
    },
    failNextLatch() {
      latchWillSucceed = false
    },
    /** The host object the worklet sees. */
    handle: {
      pending: () => generation !== 0 && available > consumed,
      pendingGeneration: () => generation,
      update() {
        if (!latchWillSucceed) {
          latchWillSucceed = true
          return -1
        }
        // Coalesce to the newest, after the latch: one buffer was taken and
        // everything it skipped is gone.
        consumed = available
        return 1_000
      },
    },
  }
}

/** Counters the tick writes, matching `useExternalTexture`'s shared values. */
function counters() {
  return {
    displayTicks: 0,
    idleTicks: 0,
    idleNoPending: 0,
    idleGenerationMismatch: 0,
    idleInactive: 0,
    idleNoSurface: 0,
    latchAttempted: 0,
    frames: 0,
  }
}

/**
 * One display tick, as the worklet performs it.
 *
 * The same branch structure as `useExternalTexture`: ask the producer, and if a
 * frame is waiting the only way out is a latch attempt.
 */
interface Consumable {
  pending(): boolean
  pendingGeneration(): number
  update(): number
}

function tick(
  c: ReturnType<typeof counters>,
  handle: Consumable | null,
  options: { enabled: boolean; surfaceGeneration: number },
) {
  c.displayTicks += 1
  if (!options.enabled) {
    c.idleInactive += 1
    c.idleTicks += 1
    return
  }
  if (!handle) {
    c.idleNoSurface += 1
    c.idleTicks += 1
    return
  }
  if (!handle.pending()) {
    const pendingFor = handle.pendingGeneration()
    if (pendingFor > 0 && pendingFor !== options.surfaceGeneration) {
      c.idleGenerationMismatch += 1
    } else {
      c.idleNoPending += 1
    }
    c.idleTicks += 1
    return
  }
  c.latchAttempted += 1
  const stamp = handle.update()
  if (stamp < 0) return
  c.frames += 1
}

const active = { enabled: true, surfaceGeneration: 1 }

describe('the whole chain', () => {
  it('carries one frame from the listener to a coalesced latch', () => {
    const p = producer()
    const c = counters()

    // 1. Native availability callback.
    p.onFrameAvailable()
    // 2. Generation-tagged pending state.
    expect(p.handle.pending()).toBe(true)
    expect(p.depth).toBe(1)

    // 3. UI display tick → 4. latch attempt.
    tick(c, p.handle, active)

    expect(c.displayTicks).toBe(1)
    expect(c.latchAttempted).toBe(1)
    expect(c.frames).toBe(1)
    // 5. Coalesced: nothing is left waiting.
    expect(p.depth).toBe(0)
    expect(p.handle.pending()).toBe(false)
    // And no idle of any kind was touched.
    expect(c.idleTicks).toBe(0)
  })

  it('survives the picker round trip without a second announcement', () => {
    const p = producer()
    const c = counters()

    // Running normally.
    tick(c, p.handle, active)
    expect(c.idleNoPending).toBe(1)

    // Backgrounded: the loop is disarmed, so no ticks happen at all. Frames
    // keep arriving and are announced to nobody.
    for (let i = 0; i < 30; i += 1) p.onFrameAvailable()
    expect(frameLoopShouldRun({ ...active, foreground: false, mounted: true })).toBe(false)

    // Foreground. A paused player sends no further announcement — the level is
    // what carries the frame across.
    expect(frameLoopShouldRun({ ...active, foreground: true, mounted: true })).toBe(true)
    tick(c, p.handle, active)

    expect(c.latchAttempted).toBe(1)
    expect(c.frames).toBe(1)
    // Thirty announcements, one buffer, one latch. The rest were dropped by the
    // SurfaceTexture and the counters say so honestly.
    expect(p.depth).toBe(0)
  })
})

describe('the invariant: pending implies exactly one latch attempt', () => {
  it('never reaches an idle counter on a tick that saw a pending frame', () => {
    const p = producer()
    const c = counters()

    for (let i = 0; i < 20; i += 1) {
      p.onFrameAvailable()
      const idleBefore = c.idleTicks
      const attemptsBefore = c.latchAttempted
      tick(c, p.handle, active)
      expect(c.latchAttempted).toBe(attemptsBefore + 1)
      expect(c.idleTicks).toBe(idleBefore)
    }
  })

  it('attempts exactly one latch per tick, never two', () => {
    const p = producer()
    const c = counters()
    p.onFrameAvailable()
    p.onFrameAvailable()
    p.onFrameAvailable()

    tick(c, p.handle, active)
    expect(c.latchAttempted).toBe(1)
    // All three were coalesced by the one latch, so the next tick is idle.
    tick(c, p.handle, active)
    expect(c.latchAttempted).toBe(1)
    expect(c.idleNoPending).toBe(1)
  })

  it('counts a failed latch as an attempt, and leaves the frame pending', () => {
    const p = producer()
    const c = counters()
    p.onFrameAvailable()
    p.failNextLatch()

    tick(c, p.handle, active)
    expect(c.latchAttempted).toBe(1)
    expect(c.frames).toBe(0)
    // Not idle: it tried. And the frame is still there for the next tick.
    expect(c.idleTicks).toBe(0)
    expect(p.handle.pending()).toBe(true)

    tick(c, p.handle, active)
    expect(c.latchAttempted).toBe(2)
    expect(c.frames).toBe(1)
    expect(p.depth).toBe(0)
  })

  it('holds across a long run of mixed ticks', () => {
    const p = producer()
    const c = counters()
    for (let i = 0; i < 200; i += 1) {
      if (i % 4 === 0) p.onFrameAvailable()
      tick(c, p.handle, active)
    }
    // Every tick either attempted a latch or recorded exactly one idle reason.
    expect(c.latchAttempted + c.idleTicks).toBe(c.displayTicks)
    expect(
      c.idleNoPending + c.idleGenerationMismatch + c.idleInactive + c.idleNoSurface,
    ).toBe(c.idleTicks)
  })
})

describe('idle is attributed, not lumped together', () => {
  it('reports no-pending when the producer has nothing', () => {
    const c = counters()
    tick(c, producer().handle, active)
    expect(c.idleNoPending).toBe(1)
    expect(c.idleGenerationMismatch).toBe(0)
  })

  it('reports a generation mismatch when a frame waits for another surface', () => {
    // A frame is pending and nobody will ever take it: the consumer is asking
    // about a generation the producer is not keeping. Indistinguishable from
    // "nothing arrived" under a single idle count, and a completely different
    // fault.
    const p = producer()
    const c = counters()
    p.onFrameAvailable()
    p.handle.update() // drain, so `pending` is false for the mismatch path
    p.onFrameAvailable()
    p.handle.update()

    tick(c, p.handle, { enabled: true, surfaceGeneration: 2 })
    expect(c.idleGenerationMismatch).toBe(1)
    expect(c.idleNoPending).toBe(0)
  })

  it('reports inactive when the host switched the texture off', () => {
    const c = counters()
    tick(c, producer().handle, { enabled: false, surfaceGeneration: 1 })
    expect(c.idleInactive).toBe(1)
    expect(c.idleTicks).toBe(1)
  })

  it('reports no-surface when there is no host object', () => {
    const c = counters()
    tick(c, null, active)
    expect(c.idleNoSurface).toBe(1)
  })

  it('checks inactive before surface, so a disabled tick is not miscounted', () => {
    const c = counters()
    tick(c, null, { enabled: false, surfaceGeneration: 1 })
    expect(c.idleInactive).toBe(1)
    expect(c.idleNoSurface).toBe(0)
  })
})

describe('generations', () => {
  it('rejects availability from a listener that fired after retirement', () => {
    const p = producer()
    const generationBefore = p.generation
    p.retire()
    p.onFrameAvailable(generationBefore)
    expect(p.rejected).toBe(1)
    expect(p.handle.pending()).toBe(false)
  })

  it('starts a replacement surface with nothing pending', () => {
    const p = producer()
    p.onFrameAvailable()
    p.replace()
    expect(p.handle.pending()).toBe(false)
    expect(p.depth).toBe(0)
  })

  it('latches the first frame of a replacement surface', () => {
    const p = producer()
    const c = counters()
    p.replace()
    p.onFrameAvailable()
    tick(c, p.handle, { enabled: true, surfaceGeneration: p.generation })
    expect(c.latchAttempted).toBe(1)
    expect(c.frames).toBe(1)
  })
})

/**
 * The callback starts before the surface exists, which is the ordinary order.
 *
 * `create` needs Skia's GL context current on the UI runtime, and that is only
 * true once a canvas has drawn — so on every cold start the frame callback is
 * built while the surface is still `undefined`. A callback that *captured* that
 * `undefined` keeps it for life: re-arming does nothing, because a stopped loop
 * and a running loop holding nothing behave identically. Every counter stays
 * self-consistent and the preview is black.
 *
 * The box is what fixes it: the callback dereferences a UI-runtime holder on
 * each tick, so it sees whatever is in it *now*.
 */

/** A tick that reads its surface out of a holder rather than a closure. */
function boxedTick(
  c: ReturnType<typeof counters>,
  box: { value: Consumable | null },
  options: { enabled: boolean; surfaceGeneration: number },
) {
  return tick(c, box.value, options)
}

describe('a callback built before the surface', () => {
  it('latches once a surface is installed, with no remount', () => {
    const c = counters()
    // The box is empty: this is every cold start.
    const box: { value: Consumable | null } = { value: null }

    // The loop runs and finds nothing to consume, correctly.
    for (let i = 0; i < 5; i += 1) boxedTick(c, box, { enabled: true, surfaceGeneration: 0 })
    expect(c.idleNoSurface).toBe(5)
    expect(c.latchAttempted).toBe(0)

    // The surface arrives. Nothing is reinstalled and nothing remounts — the
    // holder is written, and that is the whole of it.
    const p = producer()
    box.value = p.handle

    // A frame is announced.
    p.onFrameAvailable()

    // The very next tick must latch it.
    boxedTick(c, box, active)
    expect(c.latchAttempted).toBe(1)
    expect(c.frames).toBe(1)
    expect(p.depth).toBe(0)
  })

  it('a captured surface would never latch, which is the bug', () => {
    // The same sequence against a closure that captured the empty box's
    // contents. It runs forever, reports no error, and consumes nothing.
    const c = counters()
    const capturedAtFirstRender: Consumable | null = null

    const p = producer()
    p.onFrameAvailable()

    for (let i = 0; i < 60; i += 1) {
      tick(c, capturedAtFirstRender, active)
    }

    expect(c.latchAttempted).toBe(0)
    expect(c.frames).toBe(0)
    // Self-consistent the whole way, which is why the tick invariant stayed
    // green: try + idle == disp holds perfectly while nothing is consumed.
    expect(c.latchAttempted + c.idleTicks).toBe(c.displayTicks)
    // And the producer still has the frame nobody took.
    expect(p.depth).toBe(1)
  })

  it('picks up a replacement surface without being rebuilt', () => {
    const c = counters()
    const first = producer()
    const box: { value: Consumable | null } = { value: first.handle }

    first.onFrameAvailable()
    boxedTick(c, box, active)
    expect(c.frames).toBe(1)

    // The surface is replaced — a background, a remount, a retry that won.
    const second = producer()
    second.replace() // generation 2
    box.value = second.handle
    second.onFrameAvailable()

    boxedTick(c, box, { enabled: true, surfaceGeneration: second.generation })
    expect(c.frames).toBe(2)
  })
})

describe('the strengthened invariant', () => {
  /** A producer whose query answers from a *different* instance: the stale case. */
  function splitBrain() {
    const real = producer()
    return {
      real,
      handle: {
        // The consumer's query, wired to an object that knows nothing.
        pending: () => false,
        pendingGeneration: () => real.generation,
        pendingDepth: () => real.depth,
        update: () => -1,
      },
    }
  }

  it('catches a consumer whose query disagrees with the producer', () => {
    // The tick invariant cannot see this: every tick is accounted for, and the
    // consumer's own numbers are perfectly consistent. Only comparing the
    // producer's depth against the consumer's answer reveals it.
    const split = splitBrain()
    split.real.onFrameAvailable()

    let disagreements = 0
    const c = counters()
    for (let i = 0; i < 10; i += 1) {
      const ready = split.handle.pending()
      if (!ready && split.handle.pendingDepth() > 0 && split.handle.pendingGeneration() === 1) {
        disagreements += 1
      }
      tick(c, split.handle, active)
    }

    expect(disagreements).toBe(10)
    // Meanwhile the weaker invariant is entirely happy.
    expect(c.latchAttempted + c.idleTicks).toBe(c.displayTicks)
  })

  it('stays at zero when both halves share one instance', () => {
    const p = producer()
    const c = counters()
    let disagreements = 0

    for (let i = 0; i < 50; i += 1) {
      if (i % 3 === 0) p.onFrameAvailable()
      const ready = p.handle.pending()
      if (!ready && p.depth > 0 && p.handle.pendingGeneration() === 1) disagreements += 1
      tick(c, p.handle, active)
    }

    expect(disagreements).toBe(0)
    expect(c.frames).toBeGreaterThan(0)
  })

  it('does not fire when the depth belongs to another generation', () => {
    // Pending for a surface the consumer is not asking about is a mismatch, not
    // a disagreement — a different fault with a different fix.
    const p = producer()
    p.onFrameAvailable()
    let disagreements = 0
    const ready = p.handle.pending()
    if (!ready && p.depth > 0 && p.handle.pendingGeneration() === 99) disagreements += 1
    expect(disagreements).toBe(0)
  })
})
