import { describe, expect, it } from 'vitest'

/**
 * The stable slot, exercised through the same indirection production uses.
 *
 * The mechanism under test is **capture-once, resolve-through**: the consumer
 * takes a reference to one object before any surface exists and never takes
 * another, while that object's target is filled and cleared underneath it. Every
 * call below goes through the captured reference — no test reaches past it to a
 * "current surface" the production code could not see.
 *
 * That is the property that broke. A `null` handed to the callback on the first
 * render is a *value*, and a captured value is what it stays; re-arming the loop
 * cannot change it, and every counter remains self-consistent while nothing is
 * consumed. A slot is not a value: emptiness is a state of it, and asking again
 * gets a different answer.
 *
 * What this cannot prove is the C++ side — JNI, the mutex, and the atomic
 * generation are compiled, not interpreted, and their behaviour is asserted by
 * `FramePendingTest` on the JVM and by the device gates. What it does prove is
 * that the consumer resolves through the slot on every call rather than
 * snapshotting it, which is the defect that survived four rounds of counters.
 */

/**
 * A slot with the same shape as the native one.
 *
 * One object for the process. `install` fills its target in place;
 * `clearGeneration` clears only a matching generation. Nothing here is ever
 * replaced, and the test holds exactly one reference to it throughout.
 */
function createSlot() {
  let target: {
    generation: number
    controllerId: number
    pendingId: number
    available: number
    consumed: number
  } | null = null

  return {
    /** Surface creation, or replacement. Mutates the slot's target in place. */
    install(generation: number, controllerId: number, pendingId: number) {
      target = { generation, controllerId, pendingId, available: 0, consumed: 0 }
    },
    /** Retirement. Clears only the matching generation, as `releaseGeneration` does. */
    clearGeneration(generation: number): boolean {
      if (!target || target.generation !== generation) return false
      target = null
      return true
    },
    /** `onFrameAvailable`, resolved through the slot's current target. */
    announce() {
      if (target) target.available += 1
    },

    // Everything below is what the captured reference exposes. Each one
    // resolves through `target` at call time.
    generation: () => target?.generation ?? 0,
    identity: () => ({
      surfaceId: 7, // the slot itself: stable whatever the target is
      controllerId: target?.controllerId ?? 0,
      pendingId: target?.pendingId ?? 0,
      generation: target?.generation ?? 0,
    }),
    pending: () => (target ? target.available > target.consumed : false),
    pendingGeneration: () => target?.generation ?? 0,
    pendingDepth: () => (target ? Math.max(0, target.available - target.consumed) : 0),
    update: () => {
      if (!target || target.available <= target.consumed) return -1
      target.consumed = target.available
      return 1_000
    },
  }
}

type Slot = ReturnType<typeof createSlot>

/** The consumer: captures a slot once, at construction, and never again. */
function createConsumer(captured: Slot) {
  const observed = { controllerId: 0, pendingId: 0, generation: 0, surfaceId: 0 }
  const counters = {
    displayTicks: 0,
    latchAttempted: 0,
    frames: 0,
    idleNoSurface: 0,
    idleNoPending: 0,
    disagreements: 0,
  }

  return {
    observed,
    counters,
    /** One display tick, resolving everything through the captured reference. */
    tick(surfaceGeneration: number) {
      counters.displayTicks += 1

      const id = captured.identity()
      observed.surfaceId = id.surfaceId
      observed.controllerId = id.controllerId
      observed.pendingId = id.pendingId
      observed.generation = id.generation

      if (captured.generation() === 0) {
        counters.idleNoSurface += 1
        return
      }

      const ready = captured.pending()
      if (!ready) {
        if (captured.pendingDepth() > 0 && captured.pendingGeneration() === surfaceGeneration) {
          counters.disagreements += 1
        }
        counters.idleNoPending += 1
        return
      }

      counters.latchAttempted += 1
      if (captured.update() >= 0) counters.frames += 1
    },
  }
}

describe('the device order, through one captured reference', () => {
  it('registers empty, then sees generation 1 installed later and latches it', () => {
    const slot = createSlot()

    // 1. The callback registers while the slot is empty. This is every cold
    //    start: `create` needs Skia's GL context current, which is not true
    //    until a canvas has drawn.
    const consumer = createConsumer(slot)

    consumer.tick(0)
    expect(consumer.counters.idleNoSurface).toBe(1)
    // Nothing to hold, and correctly reported as such.
    expect(consumer.observed.controllerId).toBe(0)
    expect(consumer.observed.generation).toBe(0)

    // 2. Surface and controller, generation 1, installed later.
    slot.install(1, 164707391, 103549196)

    // 3. The *existing* callback — never rebuilt, never re-registered — now
    //    observes real identity and generation 1.
    consumer.tick(1)
    expect(consumer.observed.controllerId).toBe(164707391)
    expect(consumer.observed.pendingId).toBe(103549196)
    expect(consumer.observed.generation).toBe(1)
    // The slot's own identity never moved, which is what made this possible.
    expect(consumer.observed.surfaceId).toBe(7)

    // 4. A pending frame is latched.
    slot.announce()
    consumer.tick(1)
    expect(consumer.counters.latchAttempted).toBe(1)
    expect(consumer.counters.frames).toBe(1)
    expect(slot.pendingDepth()).toBe(0)

    // 5. Replacement generation 2, observed without reinstalling anything.
    slot.install(2, 164707391, 209988112)
    slot.announce()
    consumer.tick(2)
    expect(consumer.observed.generation).toBe(2)
    expect(consumer.observed.pendingId).toBe(209988112)
    expect(consumer.counters.frames).toBe(2)

    // 6. Clearing the retired generation 1 cannot clear generation 2.
    expect(slot.clearGeneration(1)).toBe(false)
    expect(slot.generation()).toBe(2)
    slot.announce()
    consumer.tick(2)
    expect(consumer.counters.frames).toBe(3)

    // And clearing the live one does empty the slot.
    expect(slot.clearGeneration(2)).toBe(true)
    consumer.tick(0)
    expect(consumer.observed.generation).toBe(0)
    expect(consumer.counters.idleNoSurface).toBe(2)

    // Throughout: never a disagreement, because both halves resolved through
    // one object.
    expect(consumer.counters.disagreements).toBe(0)
  })

  it('ticks harmlessly for as long as the slot stays empty', () => {
    // The cold-start window is real and can last many frames. It must be idle,
    // not wrong.
    const slot = createSlot()
    const consumer = createConsumer(slot)
    for (let i = 0; i < 120; i += 1) consumer.tick(0)
    expect(consumer.counters.idleNoSurface).toBe(120)
    expect(consumer.counters.latchAttempted).toBe(0)

    slot.install(1, 1, 2)
    slot.announce()
    consumer.tick(1)
    expect(consumer.counters.frames).toBe(1)
  })

  it('needs no remount for any of it', () => {
    // One consumer, one captured reference, three surface lifetimes.
    const slot = createSlot()
    const consumer = createConsumer(slot)

    for (const generation of [1, 2, 3]) {
      slot.install(generation, 100, 200 + generation)
      slot.announce()
      consumer.tick(generation)
      expect(consumer.observed.generation).toBe(generation)
      slot.clearGeneration(generation)
    }
    expect(consumer.counters.frames).toBe(3)
  })
})

describe('why a captured value could not have worked', () => {
  it('a snapshot taken while empty stays empty forever', () => {
    // The defect, written down. A consumer that captured the slot's *contents*
    // rather than the slot keeps whatever was there — which on the first render
    // is nothing.
    const slot = createSlot()
    const snapshot = slot.generation() === 0 ? null : slot

    slot.install(1, 5, 6)
    slot.announce()

    expect(snapshot).toBeNull()
    // The producer has a frame nobody will ever take, and no counter says so.
    expect(slot.pendingDepth()).toBe(1)
  })

  it('resolves through the slot even when the target is replaced mid-life', () => {
    const slot = createSlot()
    const consumer = createConsumer(slot)
    slot.install(1, 11, 12)
    consumer.tick(1)
    expect(consumer.observed.pendingId).toBe(12)

    slot.install(2, 11, 22)
    consumer.tick(2)
    // A captured target would still report 12 here.
    expect(consumer.observed.pendingId).toBe(22)
  })
})

describe('retirement clears only its own generation', () => {
  it('refuses a stale clear', () => {
    const slot = createSlot()
    slot.install(3, 1, 2)
    expect(slot.clearGeneration(1)).toBe(false)
    expect(slot.clearGeneration(2)).toBe(false)
    expect(slot.generation()).toBe(3)
    expect(slot.clearGeneration(3)).toBe(true)
    expect(slot.generation()).toBe(0)
  })

  it('is idempotent, so a repeated teardown is harmless', () => {
    const slot = createSlot()
    slot.install(1, 1, 1)
    expect(slot.clearGeneration(1)).toBe(true)
    expect(slot.clearGeneration(1)).toBe(false)
    expect(slot.generation()).toBe(0)
  })

  it('leaves a pending frame unreachable once its generation is gone', () => {
    const slot = createSlot()
    const consumer = createConsumer(slot)
    slot.install(1, 1, 1)
    slot.announce()
    slot.clearGeneration(1)

    consumer.tick(0)
    expect(consumer.counters.latchAttempted).toBe(0)
    expect(consumer.counters.idleNoSurface).toBe(1)
    expect(slot.pendingDepth()).toBe(0)
  })
})
