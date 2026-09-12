import type { AudioProbe, MediaSource } from '@pictor-sdk/video-core'
import type { ingestManagedSource, probeAudioSource } from '@pictor-sdk/video-android'
import { describeAudioPick, type PickedAudio } from './pickAudio'

/**
 * Turning a pick into something durable enough to persist.
 *
 * Extracted from the hook because the order is the whole content: **copy, then
 * probe, then offer**. A hook is bound to a component's lifetime and cannot be
 * tested without a renderer; this can, and it is the part that would be wrong
 * quietly.
 *
 * ## Why copy first
 *
 * What a picker returns has a short life. A `content://` grant belongs to the
 * activity result that produced it, and `copyToCacheDirectory` improves on that
 * only by writing into **cache** — which Android reclaims whenever it wants
 * storage back. A project persisted with either reopens with the song gone, and
 * nothing says so until an export fails.
 *
 * So the bytes are copied into app-owned durable storage before anything else
 * looks at them, and the probe reads *that* file. Probing the pick and then
 * copying would describe a file the project may never see.
 */

/** What a pick became. @see ingestPickedAudio */
export type AudioIngestOutcome =
  | {
      status: 'ready'
      /** The durable copy. This is what a project persists. */
      source: MediaSource
      probe: AudioProbe
      managed: ManagedHandle
    }
  | {
      status: 'failed'
      /** For the log. May name a path, so it never reaches a person. */
      message: string
      /** For the screen. Names the file and nothing else. */
      userMessage: string
      /**
       * Present when a copy was made before the failure.
       *
       * The probe runs on the durable file, so a copy exists by the time a
       * probe can refuse. The caller unwinds it — this module will not, because
       * only the caller knows whether anything else has since pointed at it.
       */
      managed?: ManagedHandle
    }

/** A durable copy, and whether this pick is the reason it exists. */
export interface ManagedHandle {
  token: string
  byteLength: number
  /**
   * False when the bytes were already stored.
   *
   * A second copy of a song already in the project points at bytes an existing
   * item depends on, so a caller unwinding its own work must leave it alone.
   */
  created: boolean
}

export interface AudioIngestDeps {
  ingest: typeof ingestManagedSource
  probe: typeof probeAudioSource
  log?: (message: string) => void
}

/**
 * Copy a picked file, probe the copy, and report what it is.
 *
 * Never throws. A pick that cannot be copied or read is an answer, not an
 * exception — the user chose something, and "it could not be read" is the
 * result of choosing it.
 */
export function ingestPickedAudio(picked: PickedAudio, deps: AudioIngestDeps): AudioIngestOutcome {
  const log = deps.log ?? (() => {})
  // Shown for every failure below. Names the file the person chose and nothing
  // about where it went: a private path in an error message is a leak, and it
  // is also useless to them.
  const userMessage = `“${picked.displayName}” could not be read.`

  const ingested = deps.ingest(picked.uri)
  if (!ingested.ok) {
    log(`audio ingest failed for ${describeAudioPick(picked)}: ${ingested.reason}`)
    return { status: 'failed', message: ingested.reason, userMessage }
  }

  const managed: ManagedHandle = {
    token: ingested.token,
    byteLength: ingested.byteLength,
    created: ingested.created,
  }

  const result = deps.probe(ingested.uri)
  if (!result.ok) {
    log(`audio probe failed for ${describeAudioPick(picked)}: ${result.reason}`)
    // The copy is handed back rather than released here: only the caller knows
    // whether anything else has since pointed at these bytes.
    return { status: 'failed', message: result.reason, userMessage, managed }
  }

  log(
    `audio probe: ${describeAudioPick(picked)} · ${Math.round(result.durationUs / 1000)}ms ` +
      `track=${result.hasAudioTrack} seek=${result.seekable} · ` +
      `managed ${ingested.token.slice(0, 12)} ${ingested.byteLength}B created=${ingested.created}`,
  )

  return {
    status: 'ready',
    source: { kind: 'uri', uri: ingested.uri },
    managed,
    probe: {
      displayName: picked.displayName,
      // The probe's MIME, not the picker's: one was read from the file and the
      // other from its name.
      mimeType: result.mimeType || picked.mimeType,
      durationUs: result.durationUs,
      hasAudioTrack: result.hasAudioTrack,
      seekable: result.seekable,
    },
  }
}

/**
 * Release a copy this pick created, and only such a copy.
 *
 * The guard is the point. Deduplication means a handle can name bytes an
 * existing item is using, and releasing those because *this* pick was refused
 * would delete an unrelated item's source.
 */
export function unwindManagedAudio(
  managed: ManagedHandle | null,
  release: (token: string) => boolean,
): boolean {
  if (!managed || !managed.created) return false
  return release(managed.token)
}
