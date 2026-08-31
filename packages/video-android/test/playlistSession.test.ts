import { describe, expect, it, vi } from 'vitest'
import {
  NO_SURFACE,
  afterPrepare,
  idlePlaylistSession,
  isCurrentGeneration,
  retireSurface,
  shouldPrepare,
  type PlaylistSession,
} from '../src/playlistSession'

/**
 * The picker round trip, which is where this broke.
 *
 * Surface A exists, the picker opens and the app backgrounds, two clips arrive
 * while there is nothing to prepare against, the editor returns and builds
 * surface B — and the playlist must load, once, without the user touching
 * anything else.
 */

const CLIPS = 'file:///a.mp4|0|4000000|1|false;file:///b.mp4|0|6000000|1|false'
const EMPTY = ''

describe('the picker round trip', () => {
  it('prepares exactly once against surface B, with no further edit', () => {
    const prepared: { signature: string; generation: number }[] = []
    let session = idlePlaylistSession()

    /** One reconciliation pass, as the effect performs it. */
    const reconcile = (signature: string, generation: number, ok = true) => {
      const intent = { signature, generation }
      if (!shouldPrepare(session, intent)) return false
      prepared.push(intent)
      session = afterPrepare(session, intent, ok)
      return true
    }

    // 1. The editor opens with surface A and an empty document.
    expect(reconcile(EMPTY, 1)).toBe(true)
    expect(prepared).toEqual([{ signature: EMPTY, generation: 1 }])

    // 2. The picker opens; the app backgrounds and A is no longer usable.
    session = retireSurface(session)

    // 3. Two clips arrive while there is no surface. Nothing may be attempted —
    //    this is the refusal that used to be recorded as success.
    expect(reconcile(CLIPS, NO_SURFACE)).toBe(false)
    expect(prepared).toHaveLength(1)

    // 4. The editor returns and builds surface B.
    expect(reconcile(CLIPS, 2)).toBe(true)

    // 5. Exactly once, against B, and stable thereafter: further renders,
    //    playhead ticks and re-renders must not re-prepare.
    expect(prepared).toEqual([
      { signature: EMPTY, generation: 1 },
      { signature: CLIPS, generation: 2 },
    ])
    for (let i = 0; i < 20; i += 1) expect(reconcile(CLIPS, 2)).toBe(false)
    expect(prepared).toHaveLength(2)
    expect(session).toEqual({
      appliedSignature: CLIPS,
      appliedGeneration: 2,
      pending: false,
    })
  })

  it('retries after a refusal without waiting for another edit', () => {
    // The precise failure: `setPlaylist` threw "no presentation surface", the
    // signature was recorded anyway, and the editor waited for a document
    // change that a user who has already added their clips will never make.
    let session = idlePlaylistSession()
    const intent = { signature: CLIPS, generation: 1 }

    expect(shouldPrepare(session, intent)).toBe(true)
    session = afterPrepare(session, intent, false)

    expect(session.pending).toBe(true)
    expect(session.appliedSignature).toBeNull()
    expect(shouldPrepare(session, intent)).toBe(true)

    session = afterPrepare(session, intent, true)
    expect(shouldPrepare(session, intent)).toBe(false)
  })
})

describe('a generation is what makes readiness expressible', () => {
  const applied: PlaylistSession = {
    appliedSignature: CLIPS,
    appliedGeneration: 3,
    pending: false,
  }

  it('re-prepares when the playlist is unchanged but the surface is not', () => {
    // A player attached to a retired surface decodes, releases frames and
    // reports no error while the live texture receives nothing — a black
    // preview with healthy counters.
    expect(shouldPrepare(applied, { signature: CLIPS, generation: 4 })).toBe(true)
  })

  it('does nothing when both match', () => {
    expect(shouldPrepare(applied, { signature: CLIPS, generation: 3 })).toBe(false)
  })

  it('re-prepares when the playlist changes on a live surface', () => {
    expect(shouldPrepare(applied, { signature: EMPTY, generation: 3 })).toBe(true)
  })

  it('never prepares without a surface, whatever else changed', () => {
    for (const signature of [CLIPS, EMPTY, 'something else']) {
      expect(shouldPrepare(applied, { signature, generation: NO_SURFACE })).toBe(false)
      expect(
        shouldPrepare({ ...applied, pending: true }, { signature, generation: NO_SURFACE }),
      ).toBe(false)
    }
  })
})

describe('retiring a surface', () => {
  it('forces the next live generation to reconcile', () => {
    const session = retireSurface({
      appliedSignature: CLIPS,
      appliedGeneration: 7,
      pending: false,
    })
    expect(session.appliedGeneration).toBe(NO_SURFACE)
    expect(shouldPrepare(session, { signature: CLIPS, generation: 8 })).toBe(true)
  })

  it('keeps the signature, which still says what Media3 was asked to hold', () => {
    expect(
      retireSurface({ appliedSignature: CLIPS, appliedGeneration: 7, pending: false })
        .appliedSignature,
    ).toBe(CLIPS)
  })

  it('is idempotent, so two background events are not two retirements', () => {
    const once = retireSurface(idlePlaylistSession())
    expect(retireSurface(once)).toEqual(once)
  })
})

describe('callbacks from retired generations', () => {
  it('are ignored', () => {
    // A screen's teardown routinely runs after the next screen's setup, and an
    // asynchronous create can land after the surface it made was replaced.
    expect(isCurrentGeneration(2, 3)).toBe(false)
    expect(isCurrentGeneration(3, 3)).toBe(true)
  })

  it('treats "no surface" as never current, even against itself', () => {
    // Otherwise two absent surfaces compare equal and a caller concludes it is
    // looking at a live one.
    expect(isCurrentGeneration(NO_SURFACE, NO_SURFACE)).toBe(false)
  })

  it('lets a host drop a stale ready report', () => {
    const setReady = vi.fn()
    const live = 5
    for (const reported of [3, 4, 5, 4]) {
      if (isCurrentGeneration(reported, live)) setReady(reported)
    }
    expect(setReady).toHaveBeenCalledTimes(1)
    expect(setReady).toHaveBeenCalledWith(5)
  })
})
