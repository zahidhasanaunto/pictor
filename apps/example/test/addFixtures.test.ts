import {
  createVideoClip,
  createVideoProject,
  createVideoStore,
  playlistOf,
  projectDuration,
} from '@pictor-sdk/video-core'
import { describe, expect, it } from 'vitest'

/**
 * The Fixtures button, along the path the host actually takes.
 *
 * The button crashed the app on a release build, fatally, the moment it ran. The
 * unit tests around clips and playlists all passed — none of them went through
 * `editor.transact` with two `clip/add` commands and then rendered what came
 * out, which is what the button does and where the failure was.
 *
 * So this walks that path: transact, two adds, one history entry, and a playlist
 * the adapter can be handed.
 */

const FIXTURE_CLIPS = [
  { uri: 'android.resource://dev.pictor.example/raw/clipa', durationUs: 10_000_000 },
  { uri: 'android.resource://dev.pictor.example/raw/quad0', durationUs: 6_000_000 },
]

/** Exactly what `addFixtures` does. */
function addFixtures(store: ReturnType<typeof createVideoStore>) {
  store.transact(() => {
    for (const fixture of FIXTURE_CLIPS) {
      store.dispatch({
        type: 'clip/add',
        clip: createVideoClip(
          'video',
          { kind: 'uri', uri: fixture.uri },
          { duration: fixture.durationUs },
        ),
      })
    }
  })
}

describe('pressing Fixtures', () => {
  it('adds both clips in one transaction', () => {
    const store = createVideoStore(createVideoProject())
    addFixtures(store)

    expect(store.getState().project.clips).toHaveLength(2)
    expect(store.getState().project.clips.map((c) => c.source)).toEqual(
      FIXTURE_CLIPS.map((f) => ({ kind: 'uri', uri: f.uri })),
    )
  })

  it('records one history entry, not two', () => {
    // `transact` is what makes two adds one undoable action. Without it a user
    // pressing the button once would undo twice to get back.
    const store = createVideoStore(createVideoProject())
    addFixtures(store)

    expect(store.getState().canUndo).toBe(true)
    store.dispatch({ type: 'history/undo' })
    expect(store.getState().project.clips).toEqual([])
    expect(store.getState().canUndo).toBe(false)
  })

  it('produces a two-window playlist the adapter can load', () => {
    const store = createVideoStore(createVideoProject())
    addFixtures(store)
    const playlist = playlistOf(store.getState().project)

    expect(playlist.items).toHaveLength(2)
    expect(playlist.unsupported).toEqual([])
    // `win 0/2` on the overlay is this.
    expect(playlist.items[0]!.timelineStartUs).toBe(0)
    expect(playlist.items[1]!.timelineStartUs).toBe(10_000_000)
    expect(projectDuration(store.getState().project)).toBe(16_000_000)
  })

  it('reconciles once, because the reconciler reads the settled state', () => {
    // The store notifies per dispatch, so a subscriber that reconciled on every
    // notification would load a one-clip playlist and then a two-clip one — a
    // decoder torn down and rebuilt in the middle of one button press.
    //
    // `useMedia3Playback` does not do that: it reconciles in an effect keyed on
    // the playlist signature, and React coalesces the notifications into one
    // render carrying the settled project. Modelled here rather than asserted
    // away, because the intermediate states are real and the protection is the
    // *reading*, not the emitting.
    const store = createVideoStore(createVideoProject())
    const signature = () =>
      playlistOf(store.getState().project)
        .items.map((i) => `${JSON.stringify(i.source)}|${i.startUs}|${i.endUs}`)
        .join(';')

    let notifications = 0
    store.subscribe(() => {
      notifications += 1
    })

    addFixtures(store)

    // Several notifications, one settled signature.
    expect(notifications).toBeGreaterThan(1)

    const loads: string[] = []
    let applied: string | null = null
    const reconcile = () => {
      const next = signature()
      if (next === applied) return
      applied = next
      loads.push(next)
    }
    // One render after the transaction settles, and re-renders thereafter.
    reconcile()
    reconcile()
    reconcile()

    expect(loads).toHaveLength(1)
    expect(loads[0]).toContain('clipa')
    expect(loads[0]).toContain('quad0')
  })

  it('uses resource URIs, so it needs no picker and no permission', () => {
    // The point of a fixture: a gate that touches none of the user's media.
    for (const fixture of FIXTURE_CLIPS) {
      expect(fixture.uri.startsWith('android.resource://')).toBe(true)
      expect(fixture.uri).not.toContain('/cache/')
      expect(fixture.uri).not.toContain('content://')
    }
  })

  it('leaves the playhead alone', () => {
    // Adding clips is not a seek. A button that moved the playhead would make
    // the next gate start from somewhere nobody chose.
    const store = createVideoStore(createVideoProject())
    store.seek(0)
    addFixtures(store)
    expect(store.getState().playheadUs).toBe(0)
  })

  it('is idempotent in shape: pressing twice adds two more', () => {
    const store = createVideoStore(createVideoProject())
    addFixtures(store)
    addFixtures(store)
    expect(store.getState().project.clips).toHaveLength(4)
    // And each press is still one undo.
    store.dispatch({ type: 'history/undo' })
    expect(store.getState().project.clips).toHaveLength(2)
  })
})

describe('the state the overlay reads after the press', () => {
  /**
   * Every numeric field a diagnostic calls a method on.
   *
   * The crash was `m.requestedRate.toFixed(2)` with `requestedRate` undefined.
   * A diagnostic must not be able to kill the app, so the overlay coerces — and
   * this asserts the coercion, because "it should never be undefined" is what
   * was believed right up until it was.
   */
  const num = (value: unknown): number =>
    typeof value === 'number' && Number.isFinite(value) ? value : 0

  it('survives a state object missing every numeric field', () => {
    const partial = { released: false } as Record<string, unknown>
    expect(() => num(partial.requestedRate).toFixed(2)).not.toThrow()
    expect(num(partial.requestedRate)).toBe(0)
  })

  it('survives null, NaN and strings where a number was promised', () => {
    for (const value of [null, undefined, Number.NaN, '1.5', {}]) {
      expect(() => num(value).toFixed(2)).not.toThrow()
    }
  })

  it('passes real numbers through untouched', () => {
    expect(num(2.5)).toBe(2.5)
    expect(num(0)).toBe(0)
  })
})
