import { clampMicros, type Micros } from './time'
import { deserializeVideo, serializeVideo, VideoDeserializeError } from './serialize'
import { projectDuration } from './timeline'
import type { VideoMigration } from './serialize'
import type { VideoProject } from './types'

/**
 * An editing session across an activity or process the platform threw away.
 *
 * Hoisting the store above navigation survives a screen remount. It does not
 * survive Android recreating the process — a low-memory kill, a configuration
 * change, or the user leaving for the system picker and coming back to a fresh
 * activity. In that case the whole JavaScript heap is gone, and only what was
 * written down comes back.
 *
 * ## What is worth restoring, and what is not
 *
 * The **project** and the **playhead**, and nothing else.
 *
 * The selection is not restored: a highlighted clip and a clip rail are an
 * answer to a question the user asked before they were interrupted, and
 * restoring them puts destructive actions — Delete, Split — one tap away in a
 * context nobody re-established. An empty selection is honest about having lost
 * the thread.
 *
 * An **open history batch is never persisted**. A batch is a gesture in
 * progress; the finger that opened it is long gone. Restoring one would leave
 * the next unrelated edit joining it, and a single undo would walk back two
 * things the user thinks of as separate. A half-applied trim is not a state
 * worth preserving — the pre-gesture project is, and that is what a cancelled
 * batch leaves behind.
 *
 * Nor is the active gesture: pointers, arena mode, touch-down coordinates. They
 * describe a hand on a screen that has since been elsewhere.
 *
 * ## Restore before reconciling
 *
 * The playlist must be built from the restored project, not from the empty one
 * that exists for the first frame. Reconciling first and restoring second
 * prepares an empty playlist, then a full one — two `setPlaylist` calls, two
 * decoder initialisations, and a visible stall for something nobody asked for.
 *
 * @experimental
 */

/** The version this module writes. Bumped when the envelope shape changes. */
export const SESSION_VERSION = 1

/** What survives a process restart. @experimental */
export interface VideoSession {
  version: number
  /** The document, through the ordinary serializer and its migrations. */
  project: string
  /** Where the playhead was, in project time. */
  playheadUs: Micros
}

/**
 * Write a session down.
 *
 * Takes the project and the playhead only. The call site cannot accidentally
 * include a selection or a batch because there is nowhere to put them.
 *
 * @experimental
 */
export function serializeSession(project: VideoProject, playheadUs: Micros): string {
  const session: VideoSession = {
    version: SESSION_VERSION,
    project: serializeVideo(project),
    playheadUs: Math.round(playheadUs),
  }
  return JSON.stringify(session)
}

/** A restored session, or why there is none. @experimental */
export type SessionRestore =
  | { status: 'restored'; project: VideoProject; playheadUs: Micros }
  /** Nothing was stored. A first run, or a cleared session. */
  | { status: 'absent' }
  /** Something was stored and could not be read. The reason is kept. */
  | { status: 'unreadable'; message: string }

/**
 * Read a session back.
 *
 * Never throws. A session that cannot be parsed is a corrupt file or a version
 * from the future, and the honest response is an empty editor with a reason —
 * not a crash on launch, and not a silent empty editor that looks like data
 * loss with no explanation.
 *
 * The playhead is clamped to the restored project: a timeline that was
 * shortened by an edit which did not survive would otherwise restore a playhead
 * past its own end.
 *
 * @experimental
 */
export function deserializeSession(
  json: string | null | undefined,
  migrations: readonly VideoMigration[] = [],
): SessionRestore {
  if (json === null || json === undefined || json === '') return { status: 'absent' }

  let envelope: Partial<VideoSession>
  try {
    envelope = JSON.parse(json) as Partial<VideoSession>
  } catch (error) {
    return { status: 'unreadable', message: describe(error) }
  }

  if (typeof envelope !== 'object' || envelope === null) {
    return { status: 'unreadable', message: 'session is not an object' }
  }
  if (envelope.version !== SESSION_VERSION) {
    return {
      status: 'unreadable',
      message: `session version ${String(envelope.version)} is not ${SESSION_VERSION}`,
    }
  }
  if (typeof envelope.project !== 'string') {
    return { status: 'unreadable', message: 'session has no project' }
  }

  let project: VideoProject
  try {
    project = deserializeVideo(envelope.project, migrations)
  } catch (error) {
    return {
      status: 'unreadable',
      message: error instanceof VideoDeserializeError ? error.message : describe(error),
    }
  }

  const raw = typeof envelope.playheadUs === 'number' ? envelope.playheadUs : 0
  return {
    status: 'restored',
    project,
    playheadUs: clampMicros(Math.round(raw), 0, projectDuration(project)),
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
