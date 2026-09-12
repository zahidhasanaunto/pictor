import type { VideoExportDestination } from '@pictor-sdk/video-core'

/**
 * Where the file goes, and what is refused before anything is encoded.
 *
 * ## Refusal, never fallback
 *
 * A destination that cannot be honoured fails the export naming the reason. The
 * tempting alternative — write to the cache and return that instead — produces
 * an export that reports success while the file is nowhere the caller asked for,
 * and nothing downstream can tell that apart from having worked. A host that
 * wants a temporary can ask for one.
 *
 * ## `file:` only, for now
 *
 * A `content:` uri is not a path. A document provider need not be a filesystem,
 * so there is no directory to stage in and no rename to be atomic about;
 * publishing would have to be a copy into an opaque stream, with no way to leave
 * the previous contents intact if it failed halfway. That is a different design,
 * not a missing branch, so it is refused by name.
 *
 * ## Paths do not appear in errors
 *
 * A message that quotes `/data/user/0/com.host.app/files/private/...` puts an
 * app-private path into a log, a crash report and whatever the host displays.
 * Every reason here names the file and nothing above it.
 *
 * @experimental
 */

/** A destination this adapter can honour. @experimental */
export type ResolvedDestination =
  | { kind: 'temporary' }
  | { kind: 'file'; path: string; overwrite: boolean }

/** @experimental */
export interface DestinationDecision {
  destination: ResolvedDestination | null
  /** Empty when `destination` is set. Never contains a full path. */
  reasons: string[]
}

/**
 * The last segment, for a message that has to name something.
 *
 * Directories are the private part. A filename the caller chose is already
 * theirs, and without it a refusal cannot say which destination it refused.
 */
export function describeTarget(path: string): string {
  const trimmed = path.replace(/\/+$/, '')
  const name = trimmed.slice(trimmed.lastIndexOf('/') + 1)
  return name.length > 0 ? name : '(unnamed)'
}

const KNOWN_SCHEMES: Record<string, string> = {
  'content:': 'a content uri is not a filesystem path, so it cannot be published atomically',
  'http:': 'a remote destination cannot be written to directly',
  'https:': 'a remote destination cannot be written to directly',
  'android.resource:': 'app resources are read-only',
  'asset:': 'bundled assets are read-only',
}

/** @experimental */
export function resolveDestination(destination?: VideoExportDestination): DestinationDecision {
  if (destination === undefined) return { destination: { kind: 'temporary' }, reasons: [] }
  if (destination.kind === 'temporary') return { destination: { kind: 'temporary' }, reasons: [] }
  if (destination.kind !== 'file') {
    return {
      destination: null,
      reasons: [`destination kind '${String((destination as { kind: string }).kind)}' is not supported`],
    }
  }

  const uri = destination.uri
  if (typeof uri !== 'string' || uri.trim().length === 0) {
    return { destination: null, reasons: ['the file destination has no uri'] }
  }

  const scheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.exec(uri)?.[0]?.toLowerCase()
  if (scheme !== undefined && scheme !== 'file:') {
    const known = KNOWN_SCHEMES[scheme]
    return {
      destination: null,
      reasons: [
        known !== undefined
          ? `destination scheme '${scheme}' is not supported: ${known}`
          : `destination scheme '${scheme}' is not supported; only file: is`,
      ],
    }
  }
  if (scheme === undefined) {
    // A bare path is ambiguous — relative to what? — and accepting it would
    // silently resolve against a working directory nobody set.
    return { destination: null, reasons: ['the file destination must be a file: uri'] }
  }

  let path: string
  try {
    // `file:///a/b` and `file:/a/b` both name an absolute path; `file://host/a`
    // names another machine's, which is not something to guess at.
    const withoutScheme = uri.slice('file:'.length)
    const rest = withoutScheme.startsWith('//') ? withoutScheme.slice(2) : withoutScheme
    if (withoutScheme.startsWith('//') && !rest.startsWith('/')) {
      return {
        destination: null,
        reasons: ['the file destination names a remote host, which is not supported'],
      }
    }
    path = decodeURIComponent(rest)
  } catch {
    return { destination: null, reasons: ['the file destination uri is malformed'] }
  }

  if (!path.startsWith('/')) {
    return { destination: null, reasons: ['the file destination must be an absolute path'] }
  }
  if (path.endsWith('/')) {
    return {
      destination: null,
      reasons: ['the file destination is a directory; it must name the file to write'],
    }
  }
  if (path.includes('\0')) {
    return { destination: null, reasons: ['the file destination uri is malformed'] }
  }
  /*
    `..` is refused rather than normalised.

    Resolving it would mean a destination that names one directory and writes to
    another, and the staging file — which must live beside the target for the
    publication to be a same-filesystem rename — would be placed by arithmetic
    the caller did not do.
  */
  if (path.split('/').some((segment) => segment === '..')) {
    return { destination: null, reasons: ['the file destination must not contain ".."'] }
  }
  const name = describeTarget(path)
  if (name === '.' || name === '(unnamed)') {
    return {
      destination: null,
      reasons: ['the file destination is a directory; it must name the file to write'],
    }
  }

  return {
    destination: { kind: 'file', path, overwrite: destination.overwrite === true },
    reasons: [],
  }
}
