import type { MediaSaver, SavedMedia } from '@pictor-sdk/video-core'
import NativePictorVideoModule from './NativePictorVideo'

/**
 * Saving a finished export into Android's video collection.
 *
 * A thin boundary. The insert-pending / stream / verify / publish sequence is
 * native, because it is where the file descriptors and the cancellation live;
 * this turns one JSON result into either a {@link SavedMedia} or a typed error,
 * and gives every save an id so a cancel reaches the right one.
 *
 * ## What a failure guarantees
 *
 * Nothing partial. Every unsuccessful native path — a short write, a full disk,
 * a cancellation, an unreadable result — deletes the pending row before
 * returning, and a pending row was never visible to the gallery in the first
 * place. So a failed save leaves the collection exactly as it was.
 *
 * ## What it never does
 *
 * Delete a published item. Releasing the export's temporary is a separate act
 * on a separate file, and a saved video belongs to the user from the moment it
 * is published.
 *
 * @experimental
 */

/** Why a save did not happen. @experimental */
export class MediaSaveFailed extends Error {
  /** Safe to display: never a path, a stack, or a platform message. */
  readonly reason: string
  constructor(reason: string) {
    super(`save failed: ${reason}`)
    this.name = 'MediaSaveFailed'
    this.reason = reason
  }
}

/** A save the user asked to stop. @experimental */
export class MediaSaveCancelled extends Error {
  constructor() {
    super('save cancelled')
    this.name = 'MediaSaveCancelled'
  }
}

/**
 * Offer a saved video to the system share sheet.
 *
 * Only after a successful save, and only ever the durable `content:` uri. The
 * cache path the export produced is app-private: a receiver could not open it,
 * and handing one out is the mistake `FileUriExposedException` exists to catch.
 *
 * Sharing changes nothing. The same row is offered every time — no copy, no
 * rename, no re-publish, and nothing released.
 *
 * Returns `false` when the device has nothing that accepts a video, which is an
 * outcome rather than a failure: the saved video is untouched either way.
 *
 * @experimental
 */
export function shareSavedMedia(uri: string): { ok: boolean; noTargets: boolean; reason: string } {
  if (!NativePictorVideoModule) {
    return { ok: false, noTargets: false, reason: 'sharing is not available' }
  }
  if (!uri.startsWith('content://')) {
    /*
      Refused rather than attempted.

      The only uri worth sharing is the published one. A cache path reaching
      here would mean the save had not happened, and offering it would either
      throw on a modern target or hand a receiver something it cannot read.
    */
    return { ok: false, noTargets: false, reason: 'only a saved video can be shared' }
  }
  const result = JSON.parse(NativePictorVideoModule.mediaShare(uri)) as {
    ok?: boolean
    noTargets?: boolean
    error?: string
  }
  return {
    ok: result.ok === true,
    noTargets: result.noTargets === true,
    reason: result.error ?? '',
  }
}

let counter = 0

/** @experimental */
export function createMediaStoreSaver(): MediaSaver {
  /*
    The job whose cancel is live.

    Held so a cancel arriving after one save settled cannot stop the next: the
    id is checked natively, and clearing it here means a stray press reaches
    nothing at all.
  */
  let active: string | null = null

  const native = () => {
    if (!NativePictorVideoModule) {
      throw new MediaSaveFailed('the Pictor video native module is not installed')
    }
    return NativePictorVideoModule
  }

  return {
    async save(sourceUri: string): Promise<SavedMedia> {
      if (active !== null) {
        // Refused rather than queued: two saves of the same export would insert
        // two rows, and the user asked for one video.
        throw new MediaSaveFailed('a save is already running')
      }
      counter += 1
      const id = `save_${counter.toString(36)}`
      active = id
      let outcome: {
        ok: boolean
        uri?: string
        displayName?: string
        location?: string
        error?: string
        cancelled?: boolean
      }
      try {
        outcome = JSON.parse(await native().mediaSaveAsync(id, sourceUri))
      } finally {
        active = null
      }
      if (outcome.cancelled === true) throw new MediaSaveCancelled()
      if (!outcome.ok || typeof outcome.uri !== 'string') {
        throw new MediaSaveFailed(outcome.error ?? 'the file could not be saved')
      }
      return {
        uri: outcome.uri,
        displayName: outcome.displayName ?? '',
        location: outcome.location ?? '',
      }
    },

    cancel(): void {
      if (active === null) return
      native().mediaSaveCancel(active)
    },
  }
}

/**
 * Delete pending rows a killed process left behind.
 *
 * Worth calling once at startup. A pending row is invisible to the gallery and
 * still occupies storage, so nothing will ever prompt a user to clean one up.
 *
 * Scoped to this app's own still-pending rows under its own folder: a published
 * item is never a candidate, and neither is anything another app wrote.
 *
 * @experimental
 */
export function sweepPendingMediaSaves(): {
  swept: number
  inspected: number
  /** Pending rows seen and deliberately left alone. */
  skipped: number
} {
  if (!NativePictorVideoModule) return { swept: 0, inspected: 0, skipped: 0 }
  const result = JSON.parse(NativePictorVideoModule.mediaSaveSweepPending()) as {
    swept?: number
    inspected?: number
    skipped?: number
  }
  return {
    swept: result.swept ?? 0,
    inspected: result.inspected ?? 0,
    skipped: result.skipped ?? 0,
  }
}
