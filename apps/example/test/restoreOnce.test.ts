import {
  createVideoClip,
  createVideoProject,
  createVideoStore,
  deserializeSession,
  playlistOf,
  serializeSession,
} from '@pictor-sdk/video-core'
import { describe, expect, it, vi } from 'vitest'

/**
 * Who owns the playhead, and when.
 *
 * The store owns it across a screen remount, because the store is above the
 * screen. The persisted session owns it exactly once, at process start, before
 * anything reconciles a playlist. Nothing else may write it on a mount.
 *
 * Gate 1 failed on this: the project survived a remount and the playhead did
 * not. Two separate mechanisms reset it, and both looked like the store having
 * failed —
 *
 * - the editor's clock started at zero and immediately reported zero, so a
 *   correctly preserved store playhead was overwritten by a clock that had not
 *   been told where it was;
 * - a restore flag held per component would rerun if that component remounted,
 *   dragging the playhead back to where the process started.
 */

const twoClips = () =>
  createVideoProject({
    clips: [
      createVideoClip('video', { kind: 'uri', uri: 'file:///a.mp4' }, { duration: 10_000_000 }),
      createVideoClip('video', { kind: 'uri', uri: 'file:///b.mp4' }, { duration: 6_000_000 }),
    ],
  })

/**
 * The editor screen's clock, in the part that matters here.
 *
 * Seeded from the store at mount, and committing only after playback has run.
 */
function editorClock(store: ReturnType<typeof createVideoStore>) {
  const mountedAtUs = store.getState().playheadUs
  let value = mountedAtUs
  let hasPlayed = false
  return {
    get value() {
      return value
    },
    advanceTo(us: number) {
      value = us
    },
    played() {
      hasPlayed = true
    },
    /** The effect that runs when `playing` becomes false. */
    onNotPlaying() {
      if (!hasPlayed) return
      store.seek(value)
    },
  }
}

describe('a same-process screen remount', () => {
  it('keeps 2.880 s across unmount and remount, with no restore seek', () => {
    const store = createVideoStore(twoClips())
    const seeks: number[] = []
    store.subscribe(() => seeks.push(store.getState().playheadUs))

    // The user plays and stops at 2.880 s.
    const first = editorClock(store)
    first.played()
    first.advanceTo(2_880_000)
    first.onNotPlaying()
    expect(store.getState().playheadUs).toBe(2_880_000)

    // Leave the screen and come back. A fresh clock, seeded from the store.
    const second = editorClock(store)
    expect(second.value).toBe(2_880_000)
    // Not played yet on this mount, so nothing is committed.
    second.onNotPlaying()

    expect(store.getState().playheadUs).toBe(2_880_000)
  })

  it('would have been reset by an unseeded clock, which is the bug', () => {
    const store = createVideoStore(twoClips())
    store.seek(2_880_000)

    // The old shape: a clock starting at zero, committing on mount.
    const value = 0
    const commitOnMount = () => store.seek(value)
    commitOnMount()

    expect(store.getState().playheadUs).toBe(0)
    expect(value).toBe(0)
  })

  it('lets the selection survive, because the store is still alive', () => {
    const store = createVideoStore(twoClips())
    const clip = store.getState().project.clips[0]!
    store.select([clip.id])
    // A screen remount touches neither.
    expect(store.getState().selection).toEqual([clip.id])
    expect(store.getState().playheadUs).toBe(0)
  })
})

describe('the restore seek is a session one-shot', () => {
  /** The provider's flag, owned above the writer. */
  function session(initialPlayheadUs: number, store: ReturnType<typeof createVideoStore>) {
    const restored = { current: false }
    const seeks: number[] = []
    return {
      seeks,
      /** One mount of the writer. */
      mountWriter() {
        if (restored.current) return
        restored.current = true
        if (initialPlayheadUs > 0) {
          seeks.push(initialPlayheadUs)
          store.seek(initialPlayheadUs)
        }
      },
    }
  }

  it('seeks once for a restored session, however often the writer rerenders', () => {
    const store = createVideoStore(twoClips())
    const s = session(2_880_000, store)

    for (let i = 0; i < 10; i += 1) s.mountWriter()

    expect(s.seeks).toEqual([2_880_000])
    expect(store.getState().playheadUs).toBe(2_880_000)
  })

  it('does not seek again after the user has moved on', () => {
    // The failure a per-component flag would produce: a remount drags the
    // playhead back to where the process started.
    const store = createVideoStore(twoClips())
    const s = session(2_880_000, store)
    s.mountWriter()

    store.seek(9_000_000)
    s.mountWriter()
    s.mountWriter()

    expect(store.getState().playheadUs).toBe(9_000_000)
    expect(s.seeks).toHaveLength(1)
  })

  it('issues no seek at all for a fresh session', () => {
    // Seeking to zero when the playhead is already zero is a no-op that still
    // counts as the editor having placed it, and "nobody has moved it yet" is
    // worth being able to tell apart.
    const store = createVideoStore(twoClips())
    const s = session(0, store)
    s.mountWriter()
    s.mountWriter()
    expect(s.seeks).toEqual([])
  })

  it('issues no seek for an absent session', () => {
    expect(deserializeSession(null)).toEqual({ status: 'absent' })
    const store = createVideoStore(twoClips())
    const s = session(0, store)
    s.mountWriter()
    expect(s.seeks).toEqual([])
  })
})

describe('process recreation', () => {
  it('restores the project and playhead before one reconciliation', () => {
    const before = createVideoStore(twoClips())
    before.seek(2_880_000)
    const written = serializeSession(before.getState().project, before.getState().playheadUs)

    // Cold launch: read, build the store from what was read, then reconcile.
    const restored = deserializeSession(written)
    if (restored.status !== 'restored') throw new Error('not restored')

    const setPlaylist = vi.fn()
    const store = createVideoStore(restored.project)
    const restoredOnce = { current: false }
    if (!restoredOnce.current) {
      restoredOnce.current = true
      if (restored.playheadUs > 0) store.seek(restored.playheadUs)
    }
    // Only now does anything look at the playlist.
    setPlaylist(playlistOf(store.getState().project))

    expect(store.getState().playheadUs).toBe(2_880_000)
    expect(setPlaylist).toHaveBeenCalledTimes(1)
    expect(setPlaylist.mock.calls[0]![0].items).toHaveLength(2)
  })

  it('does not restore selection, history or an open batch', () => {
    const before = createVideoStore(twoClips())
    before.select([before.getState().project.clips[0]!.id])
    before.transact(() => {
      before.dispatch({ type: 'clip/remove', id: before.getState().project.clips[1]!.id })
    })
    before.dispatch({ type: 'history/beginBatch' })

    const restored = deserializeSession(
      serializeSession(before.getState().project, before.getState().playheadUs),
    )
    if (restored.status !== 'restored') throw new Error('not restored')
    const after = createVideoStore(restored.project)

    expect(after.getState().selection).toEqual([])
    expect(after.getState().canUndo).toBe(false)
    expect(after.getState().canRedo).toBe(false)
  })
})
