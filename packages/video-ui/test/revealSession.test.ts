import {
  createVideoClip,
  createVideoStore,
  layout,
  projectDuration,
  type VideoClip,
  type VideoProject,
} from '@pictor/video-core'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createRevealCoordinator,
  REVEAL_MAX_STALE_SAMPLES,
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
}

function build(): VideoProject {
  const store = createVideoStore()
  for (const c of seed()) store.dispatch({ type: 'clip/add', clip: c })
  return store.getState().project
}

function harness(): Harness {
  let project = build()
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
  })
  return {
    coordinator,
    targets,
    project: () => project,
    setProject: (next) => {
      project = next
    },
    startOf,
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

  it('gives up rather than freezing when the player never arrives', () => {
    h.coordinator.reveal('e')
    for (let i = 0; i < REVEAL_MAX_STALE_SAMPLES; i += 1) {
      expect(h.coordinator.accept(0)).toBeNull()
    }
    // A frozen playhead would be a worse failure than a visibly wrong one.
    expect(h.coordinator.accept(0)).toBe(0)
    expect(h.coordinator.pending).toBeNull()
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
