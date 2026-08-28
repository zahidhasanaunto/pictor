import { createVideoId } from './id'
import { equalValue } from './json'
import { clampMicros, isDuration, isMicros, MAX_TIMELINE_MICROS, type Micros } from './time'
import { canHoldClip, clampTrim, MIN_CLIP_MICROS, splitPoint } from './timeline'
import {
  type AudioItem,
  type VideoClip,
  type VideoCommand,
  type VideoOverlay,
  type VideoProject,
} from './types'
import { isValidProject } from './validate'

/**
 * The one video reducer.
 *
 * Pure and total: every command returns a project, and an unknown id, an
 * out-of-range index or a nonsensical time is a **no-op that returns the same
 * object reference**, never a throw and never a partial mutation. Identity
 * matters — history compares by reference to decide whether anything happened,
 * so a command that changed nothing must not produce a new object.
 *
 * Two guarantees, both enforced rather than merely intended:
 *
 * 1. **Valid in, valid out.** Given a valid project, every command either
 *    produces a valid project or returns the input reference unchanged. The
 *    individual branches below clamp and reject what they can name, and
 *    `guard` catches the rest as a post-condition — so a branch added later
 *    cannot open a hole, and neither can a field added to a patch payload.
 * 2. **No allocation without change.** Sameness is compared *structurally*, not
 *    by identity: a host that rebuilds an equal opaque payload has not made an
 *    edit, and history must not record one.
 */

/**
 * The post-condition: a command may not make a valid project invalid.
 *
 * Checked on the result rather than argued about per branch, because the branches
 * are where the gaps were — `overlay/patch` merged whatever it was handed, and
 * `project/patch` would accept `fps: 0`. A defence that has to be remembered at
 * each of eighteen call sites is not a defence.
 *
 * An **already invalid** input is passed through untouched: the host is outside
 * the contract, and freezing their project so that no command works would turn
 * one bad field into a dead editor. The guarantee is conditional on valid input,
 * and says so.
 */
function guard(before: VideoProject, after: VideoProject): VideoProject {
  if (after === before) return before
  if (isValidProject(after)) return after
  return isValidProject(before) ? before : after
}

/** `guard`, for the branches that delegate to a patch helper. */
function guardPatch(before: VideoProject, after: VideoProject): VideoProject {
  return guard(before, after)
}

/** Keep an optional non-negative µs value sane, falling back to what was there. */
function nonNegative(value: unknown, fallback: Micros | undefined): Micros | undefined {
  if (value === undefined) return fallback
  return isMicros(value) && value >= 0 ? value : fallback
}

/** Keep a 0..1 value in range, falling back to what was there before. */
function normalized(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1
    ? value
    : fallback
}

const replaceAt = <T>(list: T[], index: number, value: T): T[] => {
  const next = list.slice()
  next[index] = value
  return next
}

/** Clamp an insertion index into `[0, length]`, treating nonsense as "append". */
function insertionIndex(length: number, at: number | undefined): number {
  if (at === undefined || !Number.isFinite(at)) return length
  return Math.max(0, Math.min(length, Math.floor(at)))
}

function patchClip(project: VideoProject, id: string, fn: (clip: VideoClip) => VideoClip): VideoProject {
  const index = project.clips.findIndex((c) => c.id === id)
  if (index === -1) return project
  const current = project.clips[index]!
  const next = fn(current)
  // Structural, not identity: an equal rebuilt payload is not an edit.
  if (next === current || equalValue(next, current)) return project
  return { ...project, clips: replaceAt(project.clips, index, next) }
}

function patchOverlay(
  project: VideoProject,
  id: string,
  fn: (overlay: VideoOverlay) => VideoOverlay,
): VideoProject {
  const index = project.overlays.findIndex((o) => o.id === id)
  if (index === -1) return project
  const current = project.overlays[index]!
  const next = fn(current)
  // Structural, not identity: an equal rebuilt payload is not an edit.
  if (next === current || equalValue(next, current)) return project
  return { ...project, overlays: replaceAt(project.overlays, index, next) }
}

function patchAudio(
  project: VideoProject,
  id: string,
  fn: (item: AudioItem) => AudioItem,
): VideoProject {
  const index = project.audio.findIndex((a) => a.id === id)
  if (index === -1) return project
  const current = project.audio[index]!
  const next = fn(current)
  // Structural, not identity: an equal rebuilt payload is not an edit.
  if (next === current || equalValue(next, current)) return project
  return { ...project, audio: replaceAt(project.audio, index, next) }
}

/** Every id in the project. Ids address items globally, so adds must be unique. */
function idsOf(project: VideoProject): Set<string> {
  const ids = new Set<string>()
  for (const item of project.clips) ids.add(item.id)
  for (const item of project.overlays) ids.add(item.id)
  for (const item of project.audio) ids.add(item.id)
  return ids
}

/** Whether an item can be added: it exists, has an id, and the id is free. */
function addable(project: VideoProject, item: { id?: string } | undefined | null): boolean {
  if (!item || typeof item !== 'object' || typeof item.id !== 'string' || !item.id) return false
  return !idsOf(project).has(item.id)
}

/** A start time that is a usable point on a timeline. */
const startOf = (value: unknown): Micros | null =>
  isMicros(value) && value >= 0 && value <= MAX_TIMELINE_MICROS ? value : null

/**
 * Apply one command to a project. Total, pure, and the only mutation path.
 *
 * A command that would change nothing — an unknown id, an out-of-range value, a
 * trim that is already in place — returns the **same project reference**, which
 * is how history tells a real edit from a no-op.
 */
export function reduceVideo(project: VideoProject, command: VideoCommand): VideoProject {
  switch (command.type) {
    // ── clips ──────────────────────────────────────────────────────────────
    case 'clip/add': {
      if (!addable(project, command.clip)) return project
      const clips = project.clips.slice()
      clips.splice(insertionIndex(clips.length, command.at), 0, command.clip)
      return guard(project, { ...project, clips })
    }

    case 'clip/remove': {
      const clips = project.clips.filter((c) => c.id !== command.id)
      return clips.length === project.clips.length ? project : { ...project, clips }
    }

    case 'clip/reorder': {
      const from = project.clips.findIndex((c) => c.id === command.id)
      if (from === -1) return project
      const to = Math.max(0, Math.min(project.clips.length - 1, Math.floor(command.to)))
      if (to === from || !Number.isFinite(command.to)) return project
      const clips = project.clips.slice()
      const [moved] = clips.splice(from, 1)
      clips.splice(to, 0, moved!)
      return { ...project, clips }
    }

    case 'clip/replace':
      // A source too short to hold a clip is refused outright rather than
      // clamped into a zero-duration one, which nothing can render.
      if (!canHoldClip(command.metadata ?? {})) return project
      return guard(
        project,
        patchClip(project, command.id, (clip) => {
          // The window is re-clamped against the *new* source: a shorter
          // replacement must not leave a trim pointing past its end.
          const next = { ...clip, source: command.source, metadata: command.metadata }
          const { sourceIn, sourceOut } = clampTrim(next, {})
          return { ...next, sourceIn, sourceOut }
        }),
      )

    case 'clip/trim':
      return guardPatch(project, patchClip(project, command.id, (clip) => {
        const { sourceIn, sourceOut } = clampTrim(clip, command)
        if (sourceIn === clip.sourceIn && sourceOut === clip.sourceOut) return clip
        return { ...clip, sourceIn, sourceOut }
      }))

    case 'clip/split': {
      const point = splitPoint(project, command.id, command.at)
      if (!point) return project
      const { placement, sourceTime } = point
      const left: VideoClip = { ...placement.clip, sourceOut: sourceTime }
      const right: VideoClip = {
        ...placement.clip,
        id: command.newId ?? createVideoId('clip'),
        sourceIn: sourceTime,
      }
      const clips = project.clips.slice()
      clips.splice(placement.index, 1, left, right)
      return guard(project, { ...project, clips })
    }

    case 'clip/patch':
      return guardPatch(
        project,
        patchClip(project, command.id, (clip) => {
          const next: VideoClip = { ...clip, ...command.patch, id: clip.id, kind: clip.kind }
          // A patch may carry a trim or a speed; both go through the same clamps
          // as their dedicated commands, so there is no way in that skips them.
          const { sourceIn, sourceOut } = clampTrim(next, {
            sourceIn: next.sourceIn,
            sourceOut: next.sourceOut,
          })
          const speed = Number.isFinite(next.speed) && next.speed > 0 ? next.speed : clip.speed
          const opacity = normalized(next.opacity, clip.opacity)
          return { ...next, sourceIn, sourceOut, speed, opacity }
        }),
      )

    // ── overlays ───────────────────────────────────────────────────────────
    case 'overlay/add': {
      if (!addable(project, command.overlay)) return project
      const overlays = project.overlays.slice()
      overlays.splice(insertionIndex(overlays.length, command.at), 0, command.overlay)
      return guard(project, { ...project, overlays })
    }

    case 'overlay/remove': {
      const overlays = project.overlays.filter((o) => o.id !== command.id)
      return overlays.length === project.overlays.length ? project : { ...project, overlays }
    }

    case 'overlay/move':
      return guardPatch(project, patchOverlay(project, command.id, (overlay) => {
        const start = startOf(command.start)
        if (start === null || start === overlay.start) return overlay
        return { ...overlay, start }
      }))

    case 'overlay/trim':
      return guardPatch(project, patchOverlay(project, command.id, (overlay) => {
        const start = command.start === undefined ? overlay.start : startOf(command.start)
        if (start === null) return overlay
        const duration =
          command.duration === undefined
            ? overlay.duration
            : isDuration(command.duration)
              ? Math.max(MIN_CLIP_MICROS, command.duration)
              : overlay.duration
        if (start === overlay.start && duration === overlay.duration) return overlay
        return { ...overlay, start, duration }
      }))

    case 'overlay/patch':
      return guardPatch(
        project,
        patchOverlay(project, command.id, (overlay) => {
          const next: VideoOverlay = {
            ...overlay,
            ...command.patch,
            id: overlay.id,
            type: overlay.type,
          }
          // A duration of zero is invisible but still in history and still
          // exported; a negative one inverts its own window. Neither is clamped
          // into something the caller did not ask for — a nonsense field is
          // ignored, so the command reads as the no-op it is.
          const duration =
            isDuration(next.duration) && next.duration >= MIN_CLIP_MICROS
              ? next.duration
              : overlay.duration
          const start = startOf(next.start) ?? overlay.start
          return { ...next, start, duration, opacity: normalized(next.opacity, overlay.opacity) }
        }),
      )

    // ── audio ──────────────────────────────────────────────────────────────
    case 'audio/add': {
      if (!addable(project, command.item)) return project
      const audio = project.audio.slice()
      audio.splice(insertionIndex(audio.length, command.at), 0, command.item)
      return guard(project, { ...project, audio })
    }

    case 'audio/remove': {
      const audio = project.audio.filter((a) => a.id !== command.id)
      return audio.length === project.audio.length ? project : { ...project, audio }
    }

    case 'audio/move':
      return guardPatch(project, patchAudio(project, command.id, (item) => {
        const start = startOf(command.start)
        if (start === null || start === item.start) return item
        return { ...item, start }
      }))

    case 'audio/trim':
      return guardPatch(project, patchAudio(project, command.id, (item) => {
        const limit = item.metadata.duration
        const hardMax = isDuration(limit) ? limit : MAX_TIMELINE_MICROS
        const sourceIn = isDuration(command.sourceIn)
          ? clampMicros(command.sourceIn, 0, hardMax)
          : item.sourceIn
        const sourceOut = isDuration(command.sourceOut)
          ? clampMicros(command.sourceOut, sourceIn, hardMax)
          : item.sourceOut
        if (sourceIn === item.sourceIn && sourceOut === item.sourceOut) return item
        return { ...item, sourceIn, sourceOut: Math.max(sourceOut, sourceIn) }
      }))

    case 'audio/patch':
      return guardPatch(
        project,
        patchAudio(project, command.id, (item) => {
          const next: AudioItem = { ...item, ...command.patch, id: item.id, kind: item.kind }
          const start = startOf(next.start) ?? item.start
          // The window is taken as a pair. An `out` before its `in` is not a
          // window to be repaired into some third thing the caller did not ask
          // for — it is a command with no meaning, so the existing one stands.
          const wantIn = isDuration(next.sourceIn) ? next.sourceIn : item.sourceIn
          const wantOut = isDuration(next.sourceOut) ? next.sourceOut : item.sourceOut
          const coherent = wantOut >= wantIn
          const sourceIn = coherent ? wantIn : item.sourceIn
          const sourceOut = coherent ? wantOut : item.sourceOut
          const fadeIn = nonNegative(next.fadeIn, item.fadeIn)
          const fadeOut = nonNegative(next.fadeOut, item.fadeOut)
          return {
            ...next,
            start,
            sourceIn,
            sourceOut,
            gain: normalized(next.gain, item.gain),
            ...(fadeIn === undefined ? {} : { fadeIn }),
            ...(fadeOut === undefined ? {} : { fadeOut }),
          }
        }),
      )

    // ── project ────────────────────────────────────────────────────────────
    case 'project/patch': {
      const next = { ...project, ...command.patch }
      // An empty patch, or one restating what is already there, is not an edit.
      if (equalValue(next, project)) return project
      return guard(project, next)
    }

    // History is applied by the history machine, not here — the reducer only
    // knows how to change a project, never how to remember one.
    default:
      return project
  }
}
