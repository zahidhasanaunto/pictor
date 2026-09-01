import { describe, expect, it } from 'vitest'
import { createVideoClip, createVideoProject } from '../src/project'
import { createVideoStore } from '../src/store'
import { trimTo } from '../src/geometry'
import {
  SESSION_VERSION,
  deserializeSession,
  serializeSession,
} from '../src/session'

/**
 * Surviving what the platform throws away.
 *
 * Two failures are being separated here, and they need different answers:
 *
 * - A **screen remount** in the same process. The store is above navigation, so
 *   nothing is lost and nothing has to be written down.
 * - **Activity or process recreation.** The heap is gone. Only what was
 *   serialized comes back, and what is deliberately *not* serialized matters as
 *   much as what is.
 */

const twoClips = () =>
  createVideoProject({
    clips: [
      createVideoClip('video', { kind: 'uri', uri: 'file:///a.mp4' }, { duration: 7_000_000 }),
      createVideoClip('video', { kind: 'uri', uri: 'file:///b.mp4' }, { duration: 9_000_000 }),
    ],
  })

describe('a committed edit survives recreation', () => {
  it('restores the project and the playhead', () => {
    const store = createVideoStore(twoClips())
    const clip = store.getState().project.clips[0]!

    store.transact(() => {
      store.dispatch({
        type: 'clip/trim',
        id: clip.id,
        ...trimTo(clip, 'right', clip.sourceOut - 2_000_000),
      })
    })
    store.seek(3_500_000)

    const written = serializeSession(store.getState().project, store.getState().playheadUs)
    const restored = deserializeSession(written)

    expect(restored.status).toBe('restored')
    if (restored.status !== 'restored') return
    expect(restored.project).toEqual(store.getState().project)
    expect(restored.playheadUs).toBe(3_500_000)
    expect(restored.project.clips[0]!.sourceOut).toBe(5_000_000)
  })

  it('restores every clip, in order, with its source and trim', () => {
    const store = createVideoStore(twoClips())
    const before = store.getState().project
    const restored = deserializeSession(serializeSession(before, 0))
    if (restored.status !== 'restored') throw new Error('not restored')

    expect(restored.project.clips.map((c) => c.id)).toEqual(before.clips.map((c) => c.id))
    expect(restored.project.clips.map((c) => c.source)).toEqual(before.clips.map((c) => c.source))
  })

  it('clamps a playhead that the restored timeline no longer reaches', () => {
    // A shortened project with a playhead from before the edit would otherwise
    // restore past its own end.
    const project = twoClips()
    const restored = deserializeSession(serializeSession(project, 999_000_000))
    if (restored.status !== 'restored') throw new Error('not restored')
    expect(restored.playheadUs).toBe(16_000_000)
  })
})

describe('what is deliberately not persisted', () => {
  it('does not carry the selection', () => {
    // A highlighted clip and its rail answer a question the user asked before
    // being interrupted. Restoring them puts Delete and Split one tap away in a
    // context nobody re-established.
    const store = createVideoStore(twoClips())
    store.select([store.getState().project.clips[0]!.id])

    const written = serializeSession(store.getState().project, store.getState().playheadUs)
    expect(written).not.toContain('selection')

    const restored = deserializeSession(written)
    if (restored.status !== 'restored') throw new Error('not restored')
    const revived = createVideoStore(restored.project)
    expect(revived.getState().selection).toEqual([])
  })

  it('does not carry an open history batch', () => {
    // The finger that opened it is long gone. A restored batch would let the
    // next unrelated edit join it, and one undo would walk back two things the
    // user thinks of as separate.
    const store = createVideoStore(twoClips())
    const clip = store.getState().project.clips[0]!

    store.dispatch({ type: 'history/beginBatch' })
    store.dispatch({
      type: 'clip/trim',
      id: clip.id,
      ...trimTo(clip, 'right', clip.sourceOut - 1_000_000),
    })
    // Recreation happens mid-gesture. What is written down is the project as it
    // stands; the batch is not part of the envelope at all.
    const written = serializeSession(store.getState().project, store.getState().playheadUs)
    const restored = deserializeSession(written)
    if (restored.status !== 'restored') throw new Error('not restored')

    const revived = createVideoStore(restored.project)
    // No batch is open, so the first edit after restoring is its own entry.
    revived.dispatch({ type: 'clip/remove', id: revived.getState().project.clips[1]!.id })
    expect(revived.getState().canUndo).toBe(true)
    revived.dispatch({ type: 'history/undo' })
    expect(revived.getState().project.clips).toHaveLength(2)
    expect(revived.getState().canUndo).toBe(false)
  })

  it('starts with an empty history rather than a restored one', () => {
    // Undo across a process death would promise to restore states that no
    // longer exist anywhere.
    const store = createVideoStore(twoClips())
    store.transact(() => {
      store.dispatch({ type: 'clip/remove', id: store.getState().project.clips[0]!.id })
    })
    expect(store.getState().canUndo).toBe(true)

    const restored = deserializeSession(
      serializeSession(store.getState().project, store.getState().playheadUs),
    )
    if (restored.status !== 'restored') throw new Error('not restored')
    expect(createVideoStore(restored.project).getState().canUndo).toBe(false)
  })
})

describe('a session that cannot be read', () => {
  it('reports absent for nothing at all', () => {
    expect(deserializeSession(null)).toEqual({ status: 'absent' })
    expect(deserializeSession(undefined)).toEqual({ status: 'absent' })
    expect(deserializeSession('')).toEqual({ status: 'absent' })
  })

  it('reports unreadable rather than throwing on garbage', () => {
    // A crash on launch is the worst possible response to a corrupt file, and a
    // silent empty editor is the second worst: it looks like data loss with no
    // explanation.
    const result = deserializeSession('{not json')
    expect(result.status).toBe('unreadable')
    if (result.status !== 'unreadable') return
    expect(result.message).toBeTruthy()
  })

  it('refuses a version it does not know', () => {
    const future = JSON.stringify({ version: SESSION_VERSION + 1, project: '{}', playheadUs: 0 })
    const result = deserializeSession(future)
    expect(result.status).toBe('unreadable')
    if (result.status !== 'unreadable') return
    expect(result.message).toContain(String(SESSION_VERSION))
  })

  it('refuses an envelope with no project', () => {
    expect(deserializeSession(JSON.stringify({ version: SESSION_VERSION })).status).toBe(
      'unreadable',
    )
  })

  it('surfaces the deserializer’s own reason for a bad project', () => {
    const result = deserializeSession(
      JSON.stringify({ version: SESSION_VERSION, project: 'not a project', playheadUs: 0 }),
    )
    expect(result.status).toBe('unreadable')
    if (result.status !== 'unreadable') return
    expect(result.message).toBeTruthy()
  })

  it('treats a missing playhead as zero rather than failing', () => {
    const store = createVideoStore(twoClips())
    const written = JSON.parse(serializeSession(store.getState().project, 5_000_000)) as {
      playheadUs?: number
    }
    delete written.playheadUs
    const result = deserializeSession(JSON.stringify(written))
    expect(result.status).toBe('restored')
    if (result.status !== 'restored') return
    expect(result.playheadUs).toBe(0)
  })
})

describe('a round trip is stable', () => {
  it('serializes what it deserialized, unchanged', () => {
    const store = createVideoStore(twoClips())
    store.seek(1_234_567)
    const once = serializeSession(store.getState().project, store.getState().playheadUs)
    const restored = deserializeSession(once)
    if (restored.status !== 'restored') throw new Error('not restored')
    expect(serializeSession(restored.project, restored.playheadUs)).toBe(once)
  })

  it('survives an empty project', () => {
    const restored = deserializeSession(serializeSession(createVideoProject(), 0))
    expect(restored.status).toBe('restored')
    if (restored.status !== 'restored') return
    expect(restored.project.clips).toEqual([])
  })
})
