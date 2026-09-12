import {
  createVideoClip,
  createVideoStore,
  layout,
  projectDuration,
  type VideoClip,
  type VideoProject,
} from '@pictor-sdk/video-core'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createRevealCoordinator,
  monotonicNow,
  REVEAL_DEADLINE_MS,
  type RevealCoordinator,
  type RevealTargets,
} from '../src/revealSession'

/**
 * The reveal, tested against the arithmetic it is forbidden from repeating.
 *
 * Every expected instant here comes from `layout()`, not from a number typed
 * into the test — if the coordinator ever grew its own placement arithmetic,
 * these would still pass, so the tests also assert the *targets* all receive
 * the same number, which is the property that actually failed on the device.
 */

const MEDIA_US = 10_000_000

const clip = (id: string, over: Partial<VideoClip> = {}): VideoClip =>
  createVideoClip(
    'video',
    { kind: 'uri', uri: `file:///${id}.mp4` },
    { duration: MEDIA_US, size: { width: 1080, height: 1920 }, fps: 30 },
    { id, sourceIn: 0, sourceOut: 2_000_000, ...over },
  )

/** Five clips, so first, middle and last are all distinct cases. */
const seed = (): VideoClip[] => [
  clip('a'),
  clip('b', { sourceIn: 500_000, sourceOut: 3_500_000 }),
  clip('c'),
  clip('d', { sourceIn: 1_000_000, sourceOut: 2_200_000 }),
  clip('e'),
]

interface Harness {
  coordinator: RevealCoordinator
  targets: { [K in keyof RevealTargets]: ReturnType<typeof vi.fn> }
  project(): VideoProject
  setProject(next: VideoProject): void
  startOf(clipId: string): number | null
  /** Move the injected monotonic clock forward. */
  advance(ms: number): void
  nowMs(): number
}

function build(): VideoProject {
  const store = createVideoStore()
  for (const c of seed()) store.dispatch({ type: 'clip/add', clip: c })
  return store.getState().project
}

function harness(options: { rate?: () => number } = {}): Harness {
  let project = build()
  // Starts well above zero so a test that forgets to advance cannot pass by
  // accident on a deadline that happened to be in the past.
  let clockMs = 10_000
  const startOf = (clipId: string) =>
    layout(project).find((p) => p.clip.id === clipId)?.start ?? null
  const targets = {
    seekStore: vi.fn(),
    setClock: vi.fn(),
    seekPlayer: vi.fn(),
  }
  const coordinator = createRevealCoordinator({
    targets,
    startOf,
    durationUs: () => projectDuration(project),
    now: () => clockMs,
    rate: options.rate,
  })
  return {
    coordinator,
    targets,
    project: () => project,
    setProject: (next) => {
      project = next
    },
    startOf,
    advance: (ms) => {
      clockMs += ms
    },
    nowMs: () => clockMs,
  }
}

/** Every target, and the same number in each. */
function converged(h: Harness): unknown[] {
  const last = (fn: ReturnType<typeof vi.fn>) => {
    const calls = fn.mock.calls
    return calls.length === 0 ? undefined : calls[calls.length - 1]![0]
  }
  return [last(h.targets.setClock), last(h.targets.seekStore), last(h.targets.seekPlayer)]
}

describe('revealing a clip', () => {
  let h: Harness
  beforeEach(() => {
    h = harness()
  })

  it.each([
    ['first', 'a'],
    ['middle', 'c'],
    ['last', 'e'],
  ])('puts store, clock and player on the %s clip’s start', (_name, id) => {
    const expected = h.startOf(id)
    const outcome = h.coordinator.reveal(id)
    expect(outcome).toEqual({ status: 'revealed', epoch: 1, timeUs: expected })
    // The claim the device disproved: all three, one number.
    expect(converged(h)).toEqual([expected, expected, expected])
  })

  it('lands exactly on the seam rather than a microsecond either side', () => {
    /*
      A seam is where one clip ends and the next begins, and it is the one
      instant where being off by a microsecond shows the wrong clip. `layout`
      is the authority for both, so the test asserts they are the same number
      rather than asserting a number.
    */
    const placements = layout(h.project())
    const seam = placements[1]!.end
    expect(placements[2]!.start).toBe(seam)
    h.coordinator.reveal('c')
    expect(converged(h)).toEqual([seam, seam, seam])
  })

  it('refuses a clip that is not in the project, and writes nothing', () => {
    expect(h.coordinator.reveal('missing')).toEqual({ status: 'unknown clip' })
    expect(h.targets.setClock).not.toHaveBeenCalled()
    expect(h.targets.seekStore).not.toHaveBeenCalled()
    expect(h.targets.seekPlayer).not.toHaveBeenCalled()
    expect(h.coordinator.pending).toBeNull()
  })

  it('clamps once, so no target sees a time past the timeline', () => {
    // A `startOf` that lies about the end — the clamp is the coordinator's,
    // and every consumer must get the clamped value, not just the store.
    const targets = { seekStore: vi.fn(), setClock: vi.fn(), seekPlayer: vi.fn() }
    const c = createRevealCoordinator({
      targets,
      startOf: () => 999_000_000,
      durationUs: () => 4_000_000,
      now: () => 0,
    })
    c.reveal('x')
    expect(targets.setClock).toHaveBeenCalledWith(4_000_000)
    expect(targets.seekStore).toHaveBeenCalledWith(4_000_000)
    expect(targets.seekPlayer).toHaveBeenCalledWith(4_000_000)
  })

  it('applies synchronously, so selecting and closing at once still reveals', () => {
    // No dismissal, no effect, no microtask: the writes are done when `reveal`
    // returns, which is what makes "select then immediately close" safe.
    h.coordinator.reveal('d')
    expect(h.targets.setClock).toHaveBeenCalledTimes(1)
    expect(converged(h)).toEqual([h.startOf('d'), h.startOf('d'), h.startOf('d')])
  })

  it('has no way to start or stop playback', () => {
    // Structural, not a convention: the transport is absent from the contract,
    // so a reveal cannot change the playing state whatever it does.
    const keys = Object.keys(h.targets).sort()
    expect(keys).toEqual(['seekPlayer', 'seekStore', 'setClock'])
  })
})

describe('epochs and late player callbacks', () => {
  let h: Harness
  beforeEach(() => {
    h = harness()
  })

  it('ignores a sample from the position the seek left', () => {
    const from = h.startOf('a')!
    h.coordinator.reveal('e')
    // The player is still answering from clip a for a few hundred milliseconds.
    expect(h.coordinator.accept(from)).toBeNull()
    expect(h.coordinator.pending?.clipId).toBe('e')
  })

  it('believes the player again once it has arrived', () => {
    const to = h.startOf('e')!
    h.coordinator.reveal('e')
    expect(h.coordinator.accept(to + 10_000)).toBe(to + 10_000)
    expect(h.coordinator.pending).toBeNull()
    // And from then on, ordinary playback samples pass straight through.
    expect(h.coordinator.accept(to + 500_000)).toBe(to + 500_000)
  })

  it('passes samples through untouched when nothing is pending', () => {
    expect(h.coordinator.accept(1_234_000)).toBe(1_234_000)
    expect(h.coordinator.accept(null)).toBeNull()
  })

  it('finishes on the last of a rapid A→C→B sequence, whatever settles', () => {
    const a = h.startOf('a')!
    const c = h.startOf('c')!
    const b = h.startOf('b')!
    h.coordinator.reveal('a')
    h.coordinator.reveal('c')
    h.coordinator.reveal('b')
    expect(h.coordinator.epoch).toBe(3)
    expect(h.coordinator.pending).toMatchObject({ clipId: 'b', epoch: 3 })
    expect(converged(h)).toEqual([b, b, b])

    // The delayed callbacks now arrive, oldest first. Neither may win.
    expect(h.coordinator.accept(a)).toBeNull()
    expect(h.coordinator.accept(c)).toBeNull()
    expect(h.coordinator.pending?.clipId).toBe('b')
    expect(h.coordinator.accept(b)).toBe(b)
  })
})

describe('the project changing under a pending reveal', () => {
  it('follows a clip that was reordered, by identity', () => {
    const h = harness()
    const before = h.startOf('e')!
    h.coordinator.reveal('e')
    expect(converged(h)).toEqual([before, before, before])

    const store = createVideoStore()
    for (const c of seed()) store.dispatch({ type: 'clip/add', clip: c })
    store.dispatch({ type: 'clip/reorder', id: 'e', to: 0 })
    h.setProject(store.getState().project)

    const after = h.startOf('e')!
    expect(after).not.toBe(before)
    expect(h.coordinator.revise()).toEqual({ status: 'moved', epoch: 2, timeUs: after })
    // Re-issued at the clip's *new* start, not at whatever now sits at the old
    // index — that would be a wrong position wearing a correct-looking reveal.
    expect(converged(h)).toEqual([after, after, after])
  })

  it('discards a pending reveal for a clip that was deleted', () => {
    const h = harness()
    h.coordinator.reveal('c')
    const seeks = h.targets.seekPlayer.mock.calls.length

    const store = createVideoStore()
    for (const c of seed()) store.dispatch({ type: 'clip/add', clip: c })
    store.dispatch({ type: 'clip/remove', id: 'c' })
    h.setProject(store.getState().project)

    expect(h.coordinator.revise()).toEqual({ status: 'discarded' })
    expect(h.coordinator.pending).toBeNull()
    // Discarded means discarded: no consolation seek to a neighbour.
    expect(h.targets.seekPlayer.mock.calls.length).toBe(seeks)
  })

  it('leaves a clip that did not move alone', () => {
    const h = harness()
    h.coordinator.reveal('c')
    expect(h.coordinator.revise()).toEqual({ status: 'unchanged' })
    expect(h.coordinator.epoch).toBe(1)
  })

  it('does nothing when there is no pending reveal', () => {
    const h = harness()
    expect(h.coordinator.revise()).toEqual({ status: 'idle' })
  })
})

describe('navigation is not an edit', () => {
  it('adds no history entry and leaves undo where it was', () => {
    const store = createVideoStore()
    for (const c of seed()) store.dispatch({ type: 'clip/add', clip: c })
    // One real edit, so there is something Undo could wrongly consume.
    store.dispatch({ type: 'clip/trim', id: 'b', sourceOut: 3_000_000 })
    const before = store.getState()

    const coordinator = createRevealCoordinator({
      targets: {
        // The store target is the real one: `seek` is documented as not
        // undoable, and this is where that claim gets tested rather than
        // assumed.
        seekStore: (timeUs) => store.seek(timeUs),
        setClock: () => {},
        seekPlayer: () => {},
      },
      startOf: (id) =>
        layout(store.getState().project).find((p) => p.clip.id === id)?.start ?? null,
      durationUs: () => projectDuration(store.getState().project),
      now: () => 0,
    })
    coordinator.reveal('d')

    const after = store.getState()
    expect(after.playheadUs).toBe(layout(after.project).find((p) => p.clip.id === 'd')!.start)
    // The project is untouched, and so is the ability to undo the trim.
    expect(after.project).toBe(before.project)
    expect(after.canUndo).toBe(before.canUndo)
    expect(after.canRedo).toBe(before.canRedo)
    store.dispatch({ type: 'history/undo' })
    expect(store.getState().project.clips.find((c) => c.id === 'b')!.sourceOut).toBe(
      3_500_000,
    )
  })
})

describe('the deadline, measured in time rather than in samples', () => {
  /**
   * The property under test is that the *outcome* depends on elapsed time.
   *
   * A sample-count limit is a poll rate in disguise: at eight rejections it gave
   * a 10 Hz player 800 ms and a 60 Hz player 133 ms to answer the same seek. So
   * each scenario below runs at three sampling rates and asserts they agree,
   * which a count-based rule cannot do.
   */
  const RATES = [
    ['slow, 4 Hz', 250],
    ['normal, 10 Hz', 100],
    ['fast, 60 Hz', 16],
  ] as const

  /** Poll until `untilMs` has elapsed, feeding the stale pre-seek position. */
  function pollStale(h: Harness, intervalMs: number, untilMs: number, staleUs: number) {
    const accepted: (number | null)[] = []
    const startedAt = h.nowMs()
    while (h.nowMs() - startedAt < untilMs) {
      h.advance(intervalMs)
      accepted.push(h.coordinator.accept(staleUs))
    }
    return accepted
  }

  it.each(RATES)('holds the epoch before the deadline at %s', (_name, intervalMs) => {
    const h = harness()
    const stale = h.startOf('a')!
    h.coordinator.reveal('e')
    const accepted = pollStale(h, intervalMs, REVEAL_DEADLINE_MS - 500, stale)
    // Every one rejected, however many there were.
    expect(accepted.every((a) => a === null)).toBe(true)
    expect(h.coordinator.pending?.clipId).toBe('e')
    expect(h.coordinator.timeouts).toBe(0)
    // The store and clock still hold the revealed instant, not the stale one.
    expect(h.targets.setClock.mock.calls.length).toBe(1)
  })

  it.each(RATES)('expires at the same moment at %s', (_name, intervalMs) => {
    const h = harness()
    const stale = h.startOf('a')!
    h.coordinator.reveal('e')
    pollStale(h, intervalMs, REVEAL_DEADLINE_MS - intervalMs, stale)
    expect(h.coordinator.pending).not.toBeNull()

    // One more poll carries it past the deadline, at every rate.
    h.advance(intervalMs)
    expect(h.coordinator.accept(stale)).toBeNull()
    expect(h.coordinator.pending).toBeNull()
    expect(h.coordinator.timeouts).toBe(1)
  })

  it('lets a 60 Hz poll survive far more rejections than a 4 Hz one', () => {
    // The direct refutation of a sample count: same scenario, same outcome,
    // wildly different numbers of samples.
    const counts = [250, 16].map((intervalMs) => {
      const h = harness()
      h.coordinator.reveal('e')
      let n = 0
      while (h.coordinator.pending !== null && n < 1000) {
        h.advance(intervalMs)
        h.coordinator.accept(0)
        n += 1
      }
      return n
    })
    expect(counts[0]).toBeLessThan(counts[1]!)
    expect(counts[1]! / counts[0]!).toBeGreaterThan(5)
  })

  it('resynchronises store and clock to the player’s latest observed position', () => {
    const h = harness()
    const target = h.startOf('e')!
    h.coordinator.reveal('e')
    const clocks = h.targets.setClock.mock.calls.length
    const stores = h.targets.seekStore.mock.calls.length
    const players = h.targets.seekPlayer.mock.calls.length

    h.advance(REVEAL_DEADLINE_MS + 1)
    const observed = 4_321_000
    expect(observed).not.toBe(target)
    expect(h.coordinator.accept(observed)).toBeNull()

    // Store and clock follow the player. The player is not seeked again — it is
    // already there, and that is where the number came from.
    expect(h.targets.setClock.mock.calls.length).toBe(clocks + 1)
    expect(h.targets.seekStore.mock.calls.length).toBe(stores + 1)
    expect(h.targets.seekPlayer.mock.calls.length).toBe(players)
    expect(h.targets.setClock.mock.calls[clocks]![0]).toBe(observed)
    expect(h.targets.seekStore.mock.calls[stores]![0]).toBe(observed)
  })

  it('does not hand the expiring sample back through the ordinary path', () => {
    // A snap-back and an arrival are different events. If the timeout returned
    // the sample, every future investigation would see convergence.
    const h = harness()
    h.coordinator.reveal('e')
    h.advance(REVEAL_DEADLINE_MS + 1)
    expect(h.coordinator.accept(0)).toBeNull()
  })

  it('counts the timeout and stays quiet when nothing times out', () => {
    const h = harness()
    h.coordinator.reveal('e')
    h.advance(REVEAL_DEADLINE_MS + 1)
    h.coordinator.accept(0)
    h.advance(REVEAL_DEADLINE_MS + 1)
    // No pending epoch, so no second timeout however long is waited.
    h.coordinator.accept(0)
    expect(h.coordinator.timeouts).toBe(1)
  })

  it('converges when the sample lands one millisecond before the deadline', () => {
    const h = harness()
    const target = h.startOf('e')!
    h.coordinator.reveal('e')
    h.advance(REVEAL_DEADLINE_MS - 1)
    expect(h.coordinator.accept(target)).toBe(target)
    expect(h.coordinator.pending).toBeNull()
    expect(h.coordinator.timeouts).toBe(0)
  })

  it('still converges on a sample that arrives after the deadline has passed', () => {
    /*
      The deadline is a floor on waiting, not a rule that the right answer
      becomes wrong. A late but correct sample is an arrival — expiring it would
      resynchronise to the position the seek asked for, then count a failure for
      having got what it wanted.
    */
    const h = harness()
    const target = h.startOf('e')!
    h.coordinator.reveal('e')
    h.advance(REVEAL_DEADLINE_MS + 1)
    expect(h.coordinator.accept(target)).toBe(target)
    expect(h.coordinator.timeouts).toBe(0)
  })

  it('expires the reveal when the same late sample is the pre-seek position', () => {
    // The mirror of the case above, so the difference is the sample and not the
    // clock.
    const h = harness()
    h.coordinator.reveal('e')
    h.advance(REVEAL_DEADLINE_MS + 1)
    expect(h.coordinator.accept(h.startOf('a')!)).toBeNull()
    expect(h.coordinator.timeouts).toBe(1)
  })

  it('gives a newer reveal its own deadline rather than the old one’s', () => {
    const h = harness()
    h.coordinator.reveal('e')
    h.advance(REVEAL_DEADLINE_MS - 100)
    // A second selection, just before the first would have expired.
    h.coordinator.reveal('c')
    const pending = h.coordinator.pending!
    expect(pending.clipId).toBe('c')
    expect(pending.deadlineAtMs).toBe(h.nowMs() + REVEAL_DEADLINE_MS)

    // The first reveal's deadline passes and nothing expires: it is gone.
    h.advance(200)
    expect(h.coordinator.accept(0)).toBeNull()
    expect(h.coordinator.pending?.clipId).toBe('c')
    expect(h.coordinator.timeouts).toBe(0)
  })

  it('gives a revised reveal a fresh deadline too', () => {
    const h = harness()
    h.coordinator.reveal('e')
    h.advance(REVEAL_DEADLINE_MS - 100)

    const store = createVideoStore()
    for (const c of seed()) store.dispatch({ type: 'clip/add', clip: c })
    store.dispatch({ type: 'clip/reorder', id: 'e', to: 0 })
    h.setProject(store.getState().project)
    h.coordinator.revise()

    expect(h.coordinator.pending!.deadlineAtMs).toBe(h.nowMs() + REVEAL_DEADLINE_MS)
  })

  it('leaves the epoch pending when the player reports no position at all', () => {
    // Nothing to resynchronise to, so nothing is decided. The deadline is
    // evaluated on the next sample that names a position.
    const h = harness()
    h.coordinator.reveal('e')
    h.advance(REVEAL_DEADLINE_MS * 10)
    expect(h.coordinator.accept(null)).toBeNull()
    expect(h.coordinator.pending?.clipId).toBe('e')
    expect(h.coordinator.timeouts).toBe(0)
  })

  it('writes no history and touches no transport when it expires', () => {
    const store = createVideoStore()
    for (const c of seed()) store.dispatch({ type: 'clip/add', clip: c })
    store.dispatch({ type: 'clip/trim', id: 'b', sourceOut: 3_000_000 })
    const before = store.getState()
    let clockMs = 10_000
    const coordinator = createRevealCoordinator({
      targets: {
        seekStore: (timeUs) => store.seek(timeUs),
        setClock: () => {},
        seekPlayer: () => {},
      },
      startOf: (id) =>
        layout(store.getState().project).find((p) => p.clip.id === id)?.start ?? null,
      durationUs: () => projectDuration(store.getState().project),
      now: () => clockMs,
    })
    coordinator.reveal('e')
    clockMs += REVEAL_DEADLINE_MS + 1
    coordinator.accept(1_000_000)

    const after = store.getState()
    expect(after.playheadUs).toBe(1_000_000)
    expect(after.project).toBe(before.project)
    expect(after.canUndo).toBe(before.canUndo)
    expect(after.canRedo).toBe(before.canRedo)
  })
})

describe('convergence while the player is playing', () => {
  it('accepts a player that arrived and kept going', () => {
    // At 1×, 400 ms of playback is 400 000 µs past the target — four times the
    // positional tolerance, and still an arrival.
    const h = harness()
    const target = h.startOf('c')!
    h.coordinator.reveal('c')
    h.advance(400)
    expect(h.coordinator.accept(target + 400_000)).toBe(target + 400_000)
    expect(h.coordinator.pending).toBeNull()
  })

  it('scales the forward allowance with the playback rate', () => {
    const fast = harness({ rate: () => 2 })
    const target = fast.startOf('c')!
    fast.coordinator.reveal('c')
    fast.advance(400)
    // 800 000 µs of project time in 400 ms of wall clock.
    expect(fast.coordinator.accept(target + 800_000)).toBe(target + 800_000)

    const normal = harness()
    normal.coordinator.reveal('c')
    normal.advance(400)
    // The same overshoot at 1× is not yet explicable by playback.
    expect(normal.coordinator.accept(target + 800_000)).toBeNull()
  })

  it('never accepts a sample behind the target, however long has elapsed', () => {
    /*
      The forward half of the window grows and the backward half does not, which
      is what makes a *backwards* reveal work: selecting clip 1 while playing
      clip 5 leaves the stale samples far ahead of the target, and a symmetric
      "close enough either side" rule would have believed them at once.
    */
    const h = harness()
    const target = h.startOf('c')!
    h.coordinator.reveal('c')
    h.advance(REVEAL_DEADLINE_MS - 1)
    expect(h.coordinator.accept(target - 200_000)).toBeNull()
    expect(h.coordinator.pending).not.toBeNull()
  })

  it('rejects the stale ahead-of-target samples of a backwards reveal', () => {
    const h = harness()
    const from = h.startOf('e')!
    h.coordinator.reveal('a')
    // Playing clip e, revealed clip a: the stale position is seconds ahead.
    h.advance(100)
    expect(h.coordinator.accept(from)).toBeNull()
    expect(h.coordinator.pending?.clipId).toBe('a')
  })
})

describe('the monotonic clock', () => {
  it('reads forward and never backward', () => {
    const a = monotonicNow()
    const b = monotonicNow()
    expect(typeof a).toBe('number')
    expect(Number.isFinite(a)).toBe(true)
    expect(b).toBeGreaterThanOrEqual(a)
  })
})
