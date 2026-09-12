import { clipDuration, projectDuration, type VideoStore } from '@pictor-sdk/video-core'

/**
 * One visit to the Speed band, from opening it to Cancel or Done.
 *
 * The measured behaviour is: the speed applies **live** — the project's duration
 * changed from 0:27 to 0:11 with the finger still down — Cancel reverts
 * completely, and Done leaves exactly one undo entry. That is the same shape as
 * a reorder drag, and it is the same mechanism: a history batch, opened when the
 * band opens and closed by whichever control the user presses.
 *
 * Live is not a nicety here. Speed changes a clip's *duration*, so the timeline
 * relayouts and the playhead may end up past the end of a project that just got
 * shorter. Applying live means the timeline the user is looking at is the
 * timeline they will get, and it means the playhead correction happens once,
 * visibly, rather than jumping when they press Done.
 *
 * **Back does not end the session.** On the device, system back with the band
 * open raised the editor-exit confirmation and a second back returned to the
 * still-open band with its pending value intact. So there is no `dismiss()`
 * here: only Cancel and Done close a session, and a host handling back should
 * leave the session alone.
 *
 * Plain logic over the store, so the orderings that matter — cancel after many
 * moves, done with no change, unmount mid-session — are testable in Node.
 *
 * @experimental
 */

/** @experimental */
export interface SpeedSession {
  readonly clipId: string | null
  /** The speed when the band opened, for restoring on cancel. */
  readonly originalSpeed: number
  /** Open the band for a clip. */
  begin(clipId: string): void
  /** Apply a speed, live. Safe to call every frame. */
  preview(speed: number): void
  /** Done: keep it, as one undo entry. */
  commit(): void
  /** Cancel: roll the batch back to the speed the band opened with. */
  cancel(): void
}

/** @experimental */
export function createSpeedSession(store: VideoStore): SpeedSession {
  let clipId: string | null = null
  let originalSpeed = 1

  return {
    get clipId() {
      return clipId
    },
    get originalSpeed() {
      return originalSpeed
    },

    begin(id) {
      if (clipId !== null) return
      const clip = store.getState().project.clips.find((c) => c.id === id)
      if (!clip) return
      clipId = id
      originalSpeed = clip.speed
      store.dispatch({ type: 'history/beginBatch' })
    },

    preview(speed) {
      if (clipId === null) return
      store.dispatch({ type: 'clip/patch', id: clipId, patch: { speed } })
      // A clip that just got faster is shorter, so the project may now end
      // before the playhead does. Re-seeking to the clamped position keeps the
      // two consistent while the finger is still moving, rather than letting a
      // stale playhead surface as a black frame on release.
      const duration = projectDuration(store.getState().project)
      if (store.getState().playheadUs > duration) store.seek(duration)
    },

    commit() {
      if (clipId === null) return
      clipId = null
      // Compared by reference, so opening the band and pressing Done without
      // moving the slider records nothing.
      store.dispatch({ type: 'history/endBatch' })
    },

    cancel() {
      if (clipId === null) return
      clipId = null
      store.dispatch({ type: 'history/cancelBatch' })
    },
  }
}

/**
 * How long a clip runs on the timeline at a given speed, without applying it.
 *
 * For a band that wants to show the resulting length before the user commits.
 * Speed divides: the source window is unchanged and the time it occupies is not.
 *
 * @experimental
 */
export function durationAtSpeed(
  store: VideoStore,
  clipId: string,
  speed: number,
): number {
  const clip = store.getState().project.clips.find((c) => c.id === clipId)
  if (!clip) return 0
  return clipDuration({ ...clip, speed })
}
