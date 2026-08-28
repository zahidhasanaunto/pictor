import { isJsonValue } from './json'
import { VIDEO_SCHEMA_VERSION } from './project'
import { describeIssues, validateProject } from './validate'
import { type VideoProject } from './types'

/**
 * Serializing projects, and bringing older ones up to date.
 *
 * A project is plain JSON by construction — that is why `MediaSource` is a
 * serializable descriptor rather than a decoder handle, why an overlay's `data`
 * is `JsonValue`, and why time is an integer rather than a `Date`.
 *
 * "By construction" is now checked. `JSON.stringify` **throws** on a `BigInt`
 * and **silently discards** a function, a `Symbol` or an `undefined` — taking
 * the key with it — so an unchecked save could report success having lost a
 * field. Both outcomes are refused here instead.
 *
 * @experimental
 */

/** One step in bringing an older serialized project up to date. */
export interface VideoMigration {
  from: number
  to: number
  up(project: any): any
}

/**
 * The migrations this build ships, applied before any a host supplies.
 *
 * **1 → 2 — the duration policy.** Version 1 had no `durationPolicy` field and
 * `projectDuration` returned the last moment of *anything*, so a v1 document
 * with music longer than its clips meant "extend". Version 2 makes the policy
 * explicit and absent means `'sequence'`, the Reels behaviour — so a v1
 * document read without migrating would silently lose its tail. The migration
 * writes the policy the document was authored under; new projects still default
 * to `'sequence'`.
 */
export const VIDEO_MIGRATIONS: readonly VideoMigration[] = [
  { from: 1, to: 2, up: (project) => ({ ...project, durationPolicy: 'extend' }) },
]

/** The project in hand cannot be written without losing or corrupting data. */
export class VideoSerializeError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'VideoSerializeError'
  }
}

/** The stored project was not a project, or could not be migrated. */
export class VideoDeserializeError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'VideoDeserializeError'
  }
}

/**
 * A project as JSON.
 *
 * Plain `JSON.stringify` once the value has been checked — the project is
 * already a serializable shape, so anything cleverer would be a second schema to
 * keep in step with the first. What is *not* optional is the check: throwing
 * {@link VideoSerializeError} on a payload that cannot round-trip is the only
 * way a host learns that its draft would come back different from how it went in.
 */
export function serializeVideo(project: VideoProject): string {
  if (!isJsonValue(project)) {
    const issues = validateProject(project)
    throw new VideoSerializeError(
      issues.length > 0
        ? `project cannot be serialized — ${describeIssues(issues)}`
        : 'project holds a value JSON cannot represent',
    )
  }
  return JSON.stringify(project)
}

/**
 * Run migrations until the project reaches `target`.
 *
 * Applied in order and only ever forward. A version with no migration to the
 * next one throws rather than being loaded as-is: silently accepting it would
 * hand the reducer a shape it does not understand.
 */
export function runVideoMigrations(
  project: any,
  migrations: readonly VideoMigration[],
  target = VIDEO_SCHEMA_VERSION,
): any {
  let current = project
  let guard = 0
  while ((current?.schemaVersion ?? 0) < target) {
    const from = current?.schemaVersion ?? 0
    const step = migrations.find((m) => m.from === from)
    if (!step) {
      throw new VideoDeserializeError(
        `no migration from schema version ${from} to ${target}`,
      )
    }
    current = step.up(current)
    current = { ...current, schemaVersion: step.to }
    if (++guard > 100) throw new VideoDeserializeError('migration loop did not converge')
  }
  return current
}

/**
 * Parse a serialized project, migrate it, and refuse it if it is not usable.
 *
 * Validation is not optional here. A project that round-trips into an invalid
 * shape would fail later, somewhere less obvious — during playback or halfway
 * through an export — so it is rejected at the boundary with every reason
 * listed.
 */
export function deserializeVideo(
  json: string,
  migrations: readonly VideoMigration[] = [],
): VideoProject {
  let parsed: any
  try {
    parsed = JSON.parse(json)
  } catch (error) {
    throw new VideoDeserializeError(`not valid JSON: ${String(error)}`)
  }
  if (typeof parsed !== 'object' || parsed === null) {
    throw new VideoDeserializeError('not an object')
  }
  if ((parsed.schemaVersion ?? 0) > VIDEO_SCHEMA_VERSION) {
    throw new VideoDeserializeError(
      `schema version ${parsed.schemaVersion} is newer than this build understands (${VIDEO_SCHEMA_VERSION})`,
    )
  }
  // Built-ins first, so a host supplying its own steps cannot accidentally
  // shadow the ones this build depends on for its own schema history.
  const migrated = runVideoMigrations(parsed, [...VIDEO_MIGRATIONS, ...migrations])
  const issues = validateProject(migrated as VideoProject)
  if (issues.length > 0) {
    throw new VideoDeserializeError(`invalid project — ${describeIssues(issues)}`)
  }
  return migrated as VideoProject
}
