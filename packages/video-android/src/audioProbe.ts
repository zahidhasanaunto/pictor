import type { AudioProbe } from '@pictor-sdk/video-core'
import { requireNative } from './player'

/**
 * Reading what a picked audio file actually contains.
 *
 * The structural half of {@link AudioProbe} lives in `@pictor-sdk/video-core`,
 * which has no decoder and never will; this is the adapter that can answer it.
 * A host calls this once, before adding, and passes the result to
 * `acceptAudioSource`.
 *
 * Nothing here identifies the file. The display name is the host's to carry —
 * a picker URI embeds an id and sometimes a user's own folder names.
 *
 * @experimental
 */

/** A probe that failed, with a reason fit for a log rather than a person. @experimental */
export interface AudioProbeFailure {
  ok: false
  /** Why the file could not be read. Diagnostic, not a user-facing sentence. */
  reason: string
}

/** What native learned, minus the display name only the host knows. @experimental */
export type AudioProbeResult = ({ ok: true } & Omit<AudioProbe, 'displayName'>) | AudioProbeFailure

/**
 * Open `uri` and report its audio.
 *
 * Never throws for an unreadable file: a pick that cannot be read is an answer,
 * and a host that had to wrap this in a `try` would be handling a normal
 * outcome as an exception. It throws only if the adapter is not installed,
 * which is a wiring mistake rather than a file.
 *
 * @experimental
 */
export function probeAudioSource(uri: string): AudioProbeResult {
  let raw: string
  try {
    raw = requireNative().probeAudioSource(uri)
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { ok: false, reason: 'probe returned unparseable JSON' }
  }

  const value = parsed as Partial<AudioProbe> & { ok?: boolean; reason?: string }
  if (value.ok !== true) {
    return { ok: false, reason: typeof value.reason === 'string' ? value.reason : 'probe failed' }
  }

  /*
    Normalised here, not trusted as-is.

    Everything downstream treats these as decided facts — `hasAudioTrack` ends
    up in `metadata.hasAudio`, which is what the encoder is told. A missing or
    malformed field must not arrive as `undefined` and read as permission.
  */
  return {
    ok: true,
    durationUs: Number.isFinite(value.durationUs) ? Number(value.durationUs) : 0,
    hasAudioTrack: value.hasAudioTrack === true,
    seekable: value.seekable === true,
    mimeType: typeof value.mimeType === 'string' ? value.mimeType : '',
  }
}
