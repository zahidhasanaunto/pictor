import type { AudioProbe } from '@pictor-sdk/video-core'
import { nativeVideoIos } from './native'

/**
 * Why a pick could not be used. Diagnostic, not a user-facing sentence.
 *
 * @experimental
 */
export interface AudioProbeFailure {
  ok: false
  reason: string
}

/** What native learned, minus the display name only the host knows. @experimental */
export type AudioProbeResult =
  | ({ ok: true } & Omit<AudioProbe, 'displayName'>)
  | AudioProbeFailure

/**
 * A picked source, copied somewhere it will still be readable tomorrow.
 *
 * @experimental
 */
export interface ManagedSource {
  /** A `file://` URI in app-owned durable storage. Safe to persist. */
  uri: string
  /** The content hash. Names the file; never derived from the user's filename. */
  token: string
  byteLength: number
  sha256: string
  /**
   * Whether this call brought the file into existence.
   *
   * False means the bytes were already stored and something else may be
   * pointing at them — a caller unwinding its own work must not release a
   * source it did not create.
   */
  created: boolean
}

/** @experimental */
export type IngestResult = ({ ok: true } & ManagedSource) | AudioProbeFailure

function parsed<T>(read: () => string, onOk: (value: Record<string, unknown>) => T): T | AudioProbeFailure {
  let raw: string
  try {
    raw = read()
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) }
  }
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return { ok: false, reason: 'native returned unparseable JSON' }
  }
  const record = value as Record<string, unknown>
  if (record.ok !== true) {
    return {
      ok: false,
      reason: typeof record.reason === 'string' ? record.reason : 'the call failed',
    }
  }
  return onOk(record)
}

function required() {
  const native = nativeVideoIos()
  if (!native) throw new Error('@pictor-sdk/video-ios: the native module is not installed')
  return native
}

/**
 * Open `uri` and report its audio.
 *
 * Never throws for an unreadable file: a pick that cannot be read is an answer,
 * and a host that had to wrap this in a `try` would be handling a normal
 * outcome as an exception. It throws only if the adapter is not installed,
 * which is a wiring mistake rather than a file.
 *
 * The fields are normalised here rather than trusted as they arrive, because
 * everything downstream treats them as decided facts — `hasAudioTrack` becomes
 * `metadata.hasAudio`, which is what the encoder is told. A missing field must
 * not arrive as `undefined` and read as permission.
 *
 * @experimental
 */
export function probeAudioSource(uri: string): AudioProbeResult {
  return parsed(
    () => required().probeAudioSource(uri),
    (value) => ({
      ok: true as const,
      mimeType: String(value.mimeType ?? ''),
      durationUs: Number(value.durationUs ?? 0),
      hasAudioTrack: value.hasAudioTrack === true,
      seekable: value.seekable === true,
    }),
  )
}

/**
 * Copy a picked source into durable, app-owned storage.
 *
 * Never throws for an unreadable source: a pick that cannot be copied is an
 * answer. It throws only if the adapter is not installed.
 *
 * @experimental
 */
export function ingestManagedSource(uri: string): IngestResult {
  return parsed(
    () => required().ingestManagedSource(uri),
    (value) => ({
      ok: true as const,
      uri: String(value.uri ?? ''),
      token: String(value.token ?? ''),
      byteLength: Number(value.byteLength ?? 0),
      sha256: String(value.sha256 ?? ''),
      created: value.created === true,
    }),
  )
}

/**
 * Drop a managed source by token.
 *
 * Only ever the token this module issued, which is a content hash — so this
 * cannot be pointed at anything but a file it stored. @experimental
 */
export function releaseManagedSource(token: string): boolean {
  try {
    const value = JSON.parse(required().releaseManagedSource(token)) as { removed?: boolean }
    return value.removed === true
  } catch {
    return false
  }
}
