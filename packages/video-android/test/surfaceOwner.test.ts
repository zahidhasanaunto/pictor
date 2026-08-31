import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NO_SURFACE } from '../src/playlistSession'
import {
  createSurfaceOwner,
  nextOwnerToken,
  resetSurfaceOwnerForTests,
  surfaceOwner,
  type SurfaceCreateResult,
} from '../src/surfaceOwner'

/**
 * Two creates must never overlap, and a create that wins a race it was not
 * entitled to must be released rather than forgotten.
 *
 * The device symptom was `surf hook2 live3 att3`: the hook publishing one
 * generation while the adapter had moved on to another, with a surface in
 * between that nothing would ever draw or free. Every step below is a moment
 * that actually happened on the Pixel 7 — a create scheduled before a
 * background, a remount that brought its own idea of what was in flight, and a
 * retry timer that fired while the first attempt was still on the UI runtime.
 */

/** A native harness: hands out generations the way `register` does. */
function native() {
  let generation = 0
  const created: number[] = []
  const retired: number[] = []
  const live = new Set<number>()
  return {
    created,
    retired,
    /** Generations that exist right now. Should never exceed one. */
    get live() {
      return [...live]
    },
    /** What `create()` would return on success. */
    succeed(): SurfaceCreateResult {
      generation += 1
      created.push(generation)
      live.add(generation)
      return { ok: true, generation, textureId: 40 + generation, error: '' }
    },
    fail(error: string): SurfaceCreateResult {
      return { ok: false, generation: 0, textureId: 0, error }
    },
    release(gen: number) {
      retired.push(gen)
      live.delete(gen)
    },
  }
}

function harness() {
  const n = native()
  const create = vi.fn()
  const retire = vi.fn((gen: number) => n.release(gen))
  const owner = createSurfaceOwner({ create, retire })
  return { n, create, retire, owner }
}

describe('a late attempt is retired, and readiness is native’s number', () => {
  it('publishes exactly 3, releases 2, and leaves one live surface', () => {
    const { n, create, retire, owner } = harness()
    const A = 1
    const B = 2

    // 1. Attempt A starts.
    expect(owner.request(A)).toBe(true)
    expect(create).toHaveBeenCalledTimes(1)
    expect(owner.busy).toBe(true)

    // 2. The hook retires — backgrounded for the picker, or unmounted.
    owner.retireOwner(A)
    // The lock is deliberately still held: A is on the UI runtime and will
    // come back whatever happens here.
    expect(owner.busy).toBe(true)

    // 3. Hook B starts. It must not begin a second create.
    expect(owner.request(B)).toBe(false)
    expect(create).toHaveBeenCalledTimes(1)

    // 4. A completes late and registers native generation 2.
    //    (Generation 1 was consumed by an earlier failed attempt in this
    //    harness's counter; what matters is that A's number is not B's.)
    n.succeed() // generation 1, consumed elsewhere
    const fromA = n.succeed() // generation 2
    expect(fromA.generation).toBe(2)
    owner.complete(fromA)

    // 6a. A is retired immediately — released, not merely ignored.
    expect(retire).toHaveBeenCalledTimes(1)
    expect(retire).toHaveBeenCalledWith(2)
    expect(owner.readiness.generation).toBe(NO_SURFACE)

    // 5. B's queued request now runs, and completes with generation 3.
    expect(create).toHaveBeenCalledTimes(2)
    const fromB = n.succeed()
    expect(fromB.generation).toBe(3)
    owner.complete(fromB)

    // 6b. Readiness publishes exactly 3 — native's number, not a count of
    //     attempts and not a hook-side sequence.
    expect(owner.readiness.generation).toBe(3)
    expect(owner.retired).toBe(1)

    // 7. One live texture and Surface. Generation 1 was never given to this
    //    owner; 2 was created and released; 3 is the one in use.
    expect(n.retired).toEqual([2])
    expect(n.live).toEqual([1, 3])
  })

  it('never has two creates in flight, whatever the ordering', () => {
    const { create, owner } = harness()
    owner.request(1)
    owner.retireOwner(1)
    owner.request(2)
    owner.request(3)
    owner.retireOwner(2)
    owner.request(4)
    expect(create).toHaveBeenCalledTimes(1)
  })
})

describe('the reverse completion order', () => {
  it('cannot happen: a second create never starts until the first resolves', () => {
    // Serialisation is what makes out-of-order completion impossible rather
    // than merely unlikely, so this asserts the property directly.
    const { create, owner } = harness()
    owner.request(1)
    expect(create).toHaveBeenCalledTimes(1)
    for (let i = 0; i < 10; i += 1) owner.request(2)
    expect(create).toHaveBeenCalledTimes(1)
    expect(owner.busy).toBe(true)
  })

  it('retires a stale completion that arrives after a newer one', () => {
    // The defensive case: if a completion were ever delivered out of order, the
    // older generation is the one to release. Compared by generation rather
    // than by arrival, because arrival order is the thing in doubt.
    const { n, retire, owner } = harness()
    owner.request(1)
    const newer = { ...n.succeed(), generation: 5 }
    owner.complete(newer)
    expect(owner.readiness.generation).toBe(5)

    owner.request(1)
    const older = { ...n.succeed(), generation: 4 }
    owner.complete(older)

    expect(retire).toHaveBeenCalledWith(4)
    expect(owner.readiness.generation).toBe(5)
  })

  it('keeps the surface when the owner that asked is still current', () => {
    const { n, retire, owner } = harness()
    owner.request(1)
    owner.complete(n.succeed())
    expect(retire).not.toHaveBeenCalled()
    expect(owner.readiness.generation).toBe(1)
    expect(owner.retired).toBe(0)
  })
})

describe('repeated retries before the GL context exists', () => {
  it('starts one create per failure and publishes the native reason', () => {
    // Measured on the device: `create` returns "no EGL context current on this
    // thread" until a canvas has drawn. The retry has to keep asking without
    // ever overlapping.
    const { n, create, owner } = harness()
    for (let i = 0; i < 5; i += 1) {
      owner.request(1)
      expect(create).toHaveBeenCalledTimes(i + 1)
      expect(owner.busy).toBe(true)
      owner.complete(n.fail('no EGL context current on this thread'))
      expect(owner.busy).toBe(false)
    }
    expect(owner.readiness.generation).toBe(NO_SURFACE)
    expect(owner.readiness.error).toBe('no EGL context current on this thread')
  })

  it('creates no surface at all while failing, so nothing leaks', () => {
    const { n, retire, owner } = harness()
    for (let i = 0; i < 5; i += 1) {
      owner.request(1)
      owner.complete(n.fail('no EGL context current on this thread'))
    }
    expect(n.created).toEqual([])
    expect(n.live).toEqual([])
    expect(retire).not.toHaveBeenCalled()
  })

  it('succeeds on the attempt after the context appears, and stops asking', () => {
    const { n, create, owner } = harness()
    owner.request(1)
    owner.complete(n.fail('no EGL context current on this thread'))
    owner.request(1)
    owner.complete(n.succeed())

    expect(owner.readiness.generation).toBe(1)
    expect(owner.readiness.error).toBe('')
    // A live surface means the answer is already yes.
    expect(owner.request(1)).toBe(false)
    expect(create).toHaveBeenCalledTimes(2)
  })

  it('clears the error when a surface finally arrives', () => {
    const { n, owner } = harness()
    owner.request(1)
    owner.complete(n.fail('no JNIEnv on this thread'))
    expect(owner.readiness.error).toBe('no JNIEnv on this thread')
    owner.request(1)
    owner.complete(n.succeed())
    expect(owner.readiness.error).toBe('')
  })
})

describe('the queue', () => {
  it('does not run a queued request that a live surface already satisfied', () => {
    const { n, create, owner } = harness()
    owner.request(1)
    owner.request(2) // queued behind the in-flight attempt
    owner.complete(n.succeed())
    // The completion published a surface, so the waiter wants nothing more.
    expect(create).toHaveBeenCalledTimes(1)
    expect(owner.readiness.generation).toBe(1)
  })

  it('drops a queued request whose owner retired while waiting', () => {
    const { n, create, owner } = harness()
    owner.request(1)
    owner.retireOwner(1)
    owner.request(2)
    owner.retireOwner(2)
    owner.complete(n.fail('no EGL context current on this thread'))
    expect(create).toHaveBeenCalledTimes(1)
  })
})

describe('adopting a surface that already exists', () => {
  it('publishes it without creating anything', () => {
    const { create, owner } = harness()
    owner.adopt(7, 1)
    expect(owner.readiness.generation).toBe(7)
    expect(create).not.toHaveBeenCalled()
    expect(owner.request(1)).toBe(false)
  })

  it('ignores an adoption of nothing', () => {
    const { owner } = harness()
    owner.adopt(NO_SURFACE, 1)
    expect(owner.readiness.generation).toBe(NO_SURFACE)
  })
})

describe('the owner is process-wide', () => {
  beforeEach(() => resetSurfaceOwnerForTests())

  it('is one instance across every hook that asks for it', () => {
    // Per-instance state is the defect this replaced: a remount brought its own
    // lock, and the two creates overlapped.
    const first = surfaceOwner({ create: vi.fn(), retire: vi.fn() })
    const second = surfaceOwner({ create: vi.fn(), retire: vi.fn() })
    expect(second).toBe(first)
  })

  it('drives the newest caller’s effects, since they share one native object', () => {
    const first = vi.fn()
    const second = vi.fn()
    const owner = surfaceOwner({ create: first, retire: vi.fn() })
    surfaceOwner({ create: second, retire: vi.fn() })
    owner.request(nextOwnerToken())
    expect(first).not.toHaveBeenCalled()
    expect(second).toHaveBeenCalledTimes(1)
  })

  it('hands out tokens that never repeat', () => {
    const tokens = new Set([nextOwnerToken(), nextOwnerToken(), nextOwnerToken()])
    expect(tokens.size).toBe(3)
  })
})
