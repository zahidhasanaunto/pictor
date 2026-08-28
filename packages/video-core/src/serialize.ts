import { VIDEO_SCHEMA_VERSION } from './project'
import { describeIssues, validateProject } from './validate'
import { type VideoProject } from './types'

/**
 * Serializing projects, and bringing older ones up to date.
 *
 * A project is plain JSON by construction — that is why `MediaSource` is
 * `unknown` and not a class, and why time is a number rather than a Date.
 *
 * @experimental
 */

/** One step in bringing an older serialized project up to date. */
export interface VideoMigration {
  from: number
  to: number
  up(project: any): any
}

/** The stored project was not a project, or could not be migrated. */
export class VideoDeserializeError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'VideoDeserializeError'
  }
}

/**
 * A project as JSON. Plain `JSON.stringify`, deliberately: the project is
 * already a serializable value, so anything cleverer here would be a second
 * schema to keep in step with the first.
 */
export function serializeVideo(project: VideoProject): string {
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
  const migrated = runVideoMigrations(parsed, migrations)
  const issues = validateProject(migrated as VideoProject)
  if (issues.length > 0) {
    throw new VideoDeserializeError(`invalid project — ${describeIssues(issues)}`)
  }
  return migrated as VideoProject
}
