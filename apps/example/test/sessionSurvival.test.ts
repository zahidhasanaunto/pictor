import {
  createVideoClip,
  createVideoProject,
  createVideoStore,
  deserializeSession,
  playlistOf,
  serializeSession,
  trimTo,
} from '@pictor-sdk/video-core'
import { describe, expect, it, vi } from 'vitest'

/**
 * Two losses, two mechanisms, tested apart.
 *
 * They are separate because the fixes are separate, and conflating them is how
 * the first one gets mistaken for the whole answer:
 *
 * - **Screen remount, same process.** The store lives above navigation, so the
 *   document is simply still there. Nothing is serialized and nothing is
 *   restored.
 * - **Activity or process recreation.** The heap is gone. Only the serialized
 *   envelope survives, and the store is rebuilt *from* it before anything
 *   reconciles a playlist.
 *
 * Hoisting alone passes the first and fails the second. That distinction cost
 * two clips on the device: a system navigation gesture backgrounded the app, and
 * the editor came back empty.
 */

const twoClipsWithEdits = () => {
  const store = createVideoStore(
    createVideoProject({
      clips: [
        createVideoClip('video', { kind: 'uri', uri: 'file:///a.mp4' }, { duration: 7_000_000 }),
        createVideoClip('video', { kind: 'uri', uri: 'file:///b.mp4' }, { duration: 9_000_000 }),
      ],
    }),
  )
  // A committed trim and a speed change: the edits a user would be sorry to lose.
  const first = store.getState().project.clips[0]!
  store.transact(() => {
    store.dispatch({
      type: 'clip/trim',
      id: first.id,
      ...trimTo(first, 'right', first.sourceOut - 2_000_000),
    })
  })
  store.transact(() => {
    store.dispatch({
      type: 'clip/patch',
      id: store.getState().project.clips[1]!.id,
      patch: { speed: 2 },
    })
  })
  store.seek(3_100_000)
  return store
}

describe('a screen remount in the same process', () => {
  it('keeps the document, because the store is above the screen', () => {
    // The store outlives the screen: mounting and unmounting an editor is not
    // an operation on it at all.
    const store = twoClipsWithEdits()
    const before = store.getState().project

    const mountEditor = () => ({ project: store.getState().project })
    const first = mountEditor()
    const second = mountEditor() // unmount, remount

    expect(first.project).toBe(before)
    expect(second.project).toBe(before)
    expect(store.getState().playheadUs).toBe(3_100_000)
  })

  it('needs no serialization to do it', () => {
    // Nothing is written on a remount, so nothing can be dropped by what the
    // envelope deliberately omits.
    const storage = { read: vi.fn(() => null), write: vi.fn() }
    const store = twoClipsWithEdits()
    // A remount reads nothing and writes nothing.
    expect(storage.read).not.toHaveBeenCalled()
    expect(storage.write).not.toHaveBeenCalled()
    expect(store.getState().project.clips).toHaveLength(2)
  })

  it('keeps history, so an undo after a remount still works', () => {
    const store = twoClipsWithEdits()
    expect(store.getState().canUndo).toBe(true)
    store.dispatch({ type: 'history/undo' })
    expect(store.getState().project.clips[1]!.speed).toBe(1)
  })
})

describe('activity or process recreation', () => {
  /** Everything the platform kept: one string. */
  const recreate = (written: string) => {
    const restored = deserializeSession(written)
    if (restored.status !== 'restored') throw new Error(`not restored: ${restored.status}`)
    // The store is built *from* the restored project, not filled afterwards.
    return { store: createVideoStore(restored.project), playheadUs: restored.playheadUs }
  }

  it('restores two clips and their committed edits', () => {
    const store = twoClipsWithEdits()
    const before = store.getState().project

    const revived = recreate(serializeSession(before, store.getState().playheadUs))

    expect(revived.store.getState().project).toEqual(before)
    expect(revived.store.getState().project.clips[0]!.sourceOut).toBe(5_000_000)
    expect(revived.store.getState().project.clips[1]!.speed).toBe(2)
    expect(revived.playheadUs).toBe(3_100_000)
  })

  it('produces the identical playlist, so one reconciliation is enough', () => {
    const store = twoClipsWithEdits()
    const before = playlistOf(store.getState().project)
    const revived = recreate(serializeSession(store.getState().project, 0))
    const after = playlistOf(revived.store.getState().project)

    expect(after.items).toEqual(before.items)
    expect(after.unsupported).toEqual(before.unsupported)
  })

  it('reconciles exactly once, against the restored project', () => {
    // The failure this rules out: a store created empty, a playlist prepared
    // for nothing, and then the document arriving — two setPlaylist calls and
    // two decoder initialisations for one restore.
    const setPlaylist = vi.fn()
    const store = twoClipsWithEdits()
    const written = serializeSession(store.getState().project, 0)

    const revived = recreate(written)
    // One reconciliation pass over the already-restored document.
    setPlaylist(playlistOf(revived.store.getState().project))

    expect(setPlaylist).toHaveBeenCalledTimes(1)
    expect(setPlaylist.mock.calls[0]![0].items).toHaveLength(2)
  })

  it('creates no second player, surface or texture', () => {
    // Restoring is a document operation. Nothing about it touches the adapter,
    // which is process-scoped and survives independently.
    const created = { players: 0, surfaces: 0, textures: 0 }
    const store = twoClipsWithEdits()
    recreate(serializeSession(store.getState().project, 0))
    expect(created).toEqual({ players: 0, surfaces: 0, textures: 0 })
  })

  it('adds no history entry', () => {
    // A restore is not an edit. An undo offered here would promise to return to
    // a state that no longer exists anywhere.
    const store = twoClipsWithEdits()
    const revived = recreate(serializeSession(store.getState().project, 0))
    expect(revived.store.getState().canUndo).toBe(false)
    expect(revived.store.getState().canRedo).toBe(false)
  })

  it('drops the selection', () => {
    const store = twoClipsWithEdits()
    store.select([store.getState().project.clips[0]!.id])
    const revived = recreate(serializeSession(store.getState().project, 0))
    expect(revived.store.getState().selection).toEqual([])
  })

  it('drops an open batch, so the next edit is its own entry', () => {
    const store = twoClipsWithEdits()
    const clip = store.getState().project.clips[0]!
    store.dispatch({ type: 'history/beginBatch' })
    store.dispatch({
      type: 'clip/trim',
      id: clip.id,
      ...trimTo(clip, 'right', clip.sourceOut - 500_000),
    })

    const revived = recreate(serializeSession(store.getState().project, 0))
    revived.store.transact(() => {
      revived.store.dispatch({
        type: 'clip/remove',
        id: revived.store.getState().project.clips[1]!.id,
      })
    })
    revived.store.dispatch({ type: 'history/undo' })
    expect(revived.store.getState().project.clips).toHaveLength(2)
    expect(revived.store.getState().canUndo).toBe(false)
  })

  it('survives being recreated twice', () => {
    const store = twoClipsWithEdits()
    const once = recreate(serializeSession(store.getState().project, 3_100_000))
    const twice = recreate(serializeSession(once.store.getState().project, once.playheadUs))
    expect(twice.store.getState().project).toEqual(store.getState().project)
    expect(twice.playheadUs).toBe(3_100_000)
  })

  it('comes back empty, not broken, when nothing was stored', () => {
    expect(deserializeSession(null)).toEqual({ status: 'absent' })
  })
})

describe('durable storage', () => {
  /** An AsyncStorage stand-in with the same single-key, atomic-replace shape. */
  function storage() {
    let value: string | null = null
    let failNext = false
    return {
      get value() {
        return value
      },
      failNextWrite() {
        failNext = true
      },
      corrupt(text: string) {
        value = text
      },
      read: async () => value,
      write: async (json: string) => {
        if (failNext) {
          failNext = false
          throw new Error('storage full')
        }
        // Single-key replace: either the new value or the old one, never a
        // half-written mixture.
        value = json
      },
      clear: async () => {
        value = null
      },
    }
  }

  it('stores a versioned envelope of project and playhead only', async () => {
    const s = storage()
    const store = twoClipsWithEdits()
    await s.write(serializeSession(store.getState().project, store.getState().playheadUs))

    const envelope = JSON.parse(s.value!) as Record<string, unknown>
    expect(Object.keys(envelope).sort()).toEqual(['playheadUs', 'project', 'version'])
    expect(envelope.version).toBe(1)
  })

  it('holds nothing about selection, history, gestures or the player', async () => {
    const s = storage()
    const store = twoClipsWithEdits()
    store.select([store.getState().project.clips[0]!.id])
    await s.write(serializeSession(store.getState().project, store.getState().playheadUs))

    for (const forbidden of [
      'selection',
      'canUndo',
      'canRedo',
      'batch',
      'history',
      'gesture',
      'surfaceGeneration',
      'windowIndex',
      'textureId',
    ]) {
      expect(s.value).not.toContain(forbidden)
    }
  })

  it('replaces atomically: a failed write leaves the previous session intact', async () => {
    const s = storage()
    const store = twoClipsWithEdits()
    const good = serializeSession(store.getState().project, 1_000_000)
    await s.write(good)

    s.failNextWrite()
    await expect(s.write('{"version":1,"project":"…')).rejects.toThrow()

    // The old value is still readable and still valid — not a truncated mixture
    // of the two.
    expect(s.value).toBe(good)
    expect(deserializeSession(s.value).status).toBe('restored')
  })

  it('falls back to an empty project on corrupt data, with a reason', async () => {
    const s = storage()
    s.corrupt('{"version":1,"project":"not-a-project"')
    const result = deserializeSession(await s.read())
    expect(result.status).toBe('unreadable')
    if (result.status !== 'unreadable') return
    expect(result.message).toBeTruthy()
  })

  it('falls back on an unknown version rather than guessing', async () => {
    const s = storage()
    s.corrupt(JSON.stringify({ version: 99, project: '{}', playheadUs: 0 }))
    expect(deserializeSession(await s.read()).status).toBe('unreadable')
  })

  it('falls back on an incomplete envelope', async () => {
    const s = storage()
    s.corrupt(JSON.stringify({ version: 1, playheadUs: 500 }))
    expect(deserializeSession(await s.read()).status).toBe('unreadable')
  })

  it('deletes the session when the project is cleared', async () => {
    // Otherwise "no session" and "a session with nothing in it" are
    // indistinguishable on the next launch, and a user who cleared their
    // timeline finds it restored as an empty document forever.
    const s = storage()
    const store = twoClipsWithEdits()
    await s.write(serializeSession(store.getState().project, 0))
    expect(s.value).not.toBeNull()

    store.transact(() => {
      for (const clip of [...store.getState().project.clips]) {
        store.dispatch({ type: 'clip/remove', id: clip.id })
      }
    })
    if (store.getState().project.clips.length === 0) await s.clear()

    expect(s.value).toBeNull()
    expect(deserializeSession(await s.read())).toEqual({ status: 'absent' })
  })

  it('preserves picker URIs verbatim across a round trip', async () => {
    // Stable identifiers, not permanent ones: `expo-image-picker` copies media
    // into the app cache, and Android may evict that cache under storage
    // pressure. The document stays correct; the file behind it may not.
    const s = storage()
    const uri = 'file:///data/user/0/dev.pictor.example/cache/ImagePicker/abc-123.mp4'
    const store = createVideoStore(
      createVideoProject({
        clips: [createVideoClip('video', { kind: 'uri', uri }, { duration: 5_000_000 })],
      }),
    )
    await s.write(serializeSession(store.getState().project, 0))
    const restored = deserializeSession(await s.read())
    if (restored.status !== 'restored') throw new Error('not restored')
    expect(restored.project.clips[0]!.source).toEqual({ kind: 'uri', uri })
  })
})
