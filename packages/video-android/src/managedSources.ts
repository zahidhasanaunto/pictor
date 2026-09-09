import { requireNative } from './player'

/**
 * Media the app owns, copied out of wherever it was picked from.
 *
 * A picker returns a reference, not a file. A `content://` grant is scoped to
 * the activity result that produced it; `copyToCacheDirectory` improves on that
 * by writing into **cache**, which Android reclaims whenever it wants storage
 * back. Either way a project persisted with a picker URI reopens with media
 * that has quietly gone, and nothing says so until an export fails.
 *
 * So ingestion copies into `filesDir` and the project stores that. See
 * `ManagedSources.kt` for why the name is the content hash and why nothing is
 * ever deleted implicitly.
 *
 * @experimental
 */

/** Where a managed source lives, and what it is. @experimental */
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
export interface ManagedSourceFailure {
  ok: false
  /** Diagnostic. Never shown to a person: it may name a path. */
  reason: string
}

/** @experimental */
export type IngestResult = ({ ok: true } & ManagedSource) | ManagedSourceFailure

/**
 * Copy a picked source into durable, app-owned storage.
 *
 * Never throws for an unreadable source: a pick that cannot be copied is an
 * answer. It throws only if the adapter is not installed.
 *
 * @experimental
 */
export function ingestManagedSource(uri: string): IngestResult {
  return parse<IngestResult>(
    () => requireNative().ingestManagedSource(uri),
    (value) => ({
      ok: true,
      uri: String(value.uri ?? ''),
      token: String(value.token ?? ''),
      byteLength: Number(value.byteLength ?? 0),
      sha256: String(value.sha256 ?? ''),
      created: value.created === true,
    }),
  )
}

/**
 * Drop one managed source.
 *
 * For unwinding an ingestion whose item was never created. Not for Undo: an
 * Undo that deleted the source would leave Redo restoring an item that points
 * at nothing.
 *
 * @experimental
 */
export function releaseManagedSource(token: string): boolean {
  try {
    const value = JSON.parse(requireNative().releaseManagedSource(token)) as { removed?: boolean }
    return value.removed === true
  } catch {
    return false
  }
}

/**
 * Remove every managed source not named in `keepTokens`.
 *
 * The only thing that deletes media, and it is always given the full set of
 * what the project still references. Also removes partials a killed process
 * left behind.
 *
 * @experimental
 */
export function sweepManagedSources(keepTokens: readonly string[]): {
  removed: number
  kept: number
  partials: number
  /** Files that are not ours, counted so the accounting matches a listing. */
  skipped: number
} {
  try {
    const value = JSON.parse(
      requireNative().sweepManagedSources(JSON.stringify([...keepTokens])),
    ) as { ok?: boolean; removed?: number; kept?: number; partials?: number; skipped?: number }
    if (value.ok !== true) return { removed: 0, kept: 0, partials: 0, skipped: 0 }
    return {
      removed: Number(value.removed ?? 0),
      kept: Number(value.kept ?? 0),
      partials: Number(value.partials ?? 0),
      skipped: Number(value.skipped ?? 0),
    }
  } catch {
    // A sweep that cannot be understood removes nothing. The opposite default
    // would delete a project's media on a parse error.
    return { removed: 0, kept: 0, partials: 0, skipped: 0 }
  }
}

/**
 * Every filename in the managed directory, including partials and strays.
 *
 * Read-only accounting, so it is available in release for the same reason the
 * ledgers are: it is how a sweep is proven rather than asserted.
 * {@link managedSourceLedger} reports only well-formed sources, which cannot
 * show what a sweep left behind.
 *
 * @experimental
 */
export function managedSourceList(): { name: string; byteLength: number }[] {
  try {
    const value = JSON.parse(requireNative().managedSourceList()) as {
      items?: { name: string; byteLength: number }[]
    }
    return value.items ?? []
  } catch {
    return []
  }
}

/**
 * Gate-only: put a file in the managed directory with an exact name.
 *
 * Ingestion only ever produces well-formed, referenced sources, so the cases a
 * sweep exists to handle — an orphan, a stale partial, a file that is not ours
 * — cannot be reached through the normal API. Refused in a release build built
 * without diagnostics.
 *
 * @experimental
 */
export function seedManagedSourceForGate(name: string, bytes: number): boolean {
  try {
    const value = JSON.parse(requireNative().managedSourceGateSeed(name, bytes)) as { ok?: boolean }
    return value.ok === true
  } catch {
    return false
  }
}

/**
 * Gate-only: sweep with a keep list handed over exactly as written.
 *
 * The production path serialises its own list, so an unparseable one can never
 * reach native — which makes "an unreadable keep list deletes nothing"
 * unprovable through it. Returns what native reported.
 *
 * @experimental
 */
export function sweepManagedSourcesRawForGate(rawKeep: string): {
  ok: boolean
  removed: number
  kept: number
  partials: number
  skipped: number
} {
  try {
    const value = JSON.parse(requireNative().managedSourceGateSweepRaw(rawKeep)) as {
      ok?: boolean
      removed?: number
      kept?: number
      partials?: number
      skipped?: number
    }
    return {
      ok: value.ok === true,
      removed: Number(value.removed ?? 0),
      kept: Number(value.kept ?? 0),
      partials: Number(value.partials ?? 0),
      skipped: Number(value.skipped ?? 0),
    }
  } catch {
    return { ok: false, removed: 0, kept: 0, partials: 0, skipped: 0 }
  }
}

/** What is stored, for assertions. Tokens and sizes, never names. @experimental */
export function managedSourceLedger(): {
  count: number
  bytes: number
  items: { token: string; byteLength: number }[]
} {
  try {
    const value = JSON.parse(requireNative().managedSourceLedger()) as {
      count?: number
      bytes?: number
      items?: { token: string; byteLength: number }[]
    }
    return {
      count: Number(value.count ?? 0),
      bytes: Number(value.bytes ?? 0),
      items: value.items ?? [],
    }
  } catch {
    return { count: 0, bytes: 0, items: [] }
  }
}

/**
 * The token a managed URI names, or null if it is not one of ours.
 *
 * Lets a host collect the keep list for {@link sweepManagedSources} straight
 * from a project's sources without storing a second index that could drift.
 *
 * @experimental
 */
export function managedSourceToken(uri: string): string | null {
  const match = /\/([0-9a-f]{64})\.bin$/.exec(uri)
  return match ? match[1]! : null
}

function parse<T>(
  call: () => string,
  build: (value: Record<string, unknown>) => T,
): T | ManagedSourceFailure {
  let raw: string
  try {
    raw = call()
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) }
  }
  let value: Record<string, unknown>
  try {
    value = JSON.parse(raw) as Record<string, unknown>
  } catch {
    return { ok: false, reason: 'native returned unparseable JSON' }
  }
  if (value.ok !== true) {
    return { ok: false, reason: typeof value.reason === 'string' ? value.reason : 'failed' }
  }
  return build(value)
}
