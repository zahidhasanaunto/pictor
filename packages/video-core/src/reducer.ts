import { createVideoId } from './id'
import { clampMicros, isDuration, isMicros, MAX_TIMELINE_MICROS, type Micros } from './time'
import { clampTrim, MIN_CLIP_MICROS, splitPoint } from './timeline'
import {
  type AudioItem,
  type VideoClip,
  type VideoCommand,
  type VideoOverlay,
  type VideoProject,
} from './types'

/**
 * The one video reducer.
 *
 * Pure and total: every command returns a project, and an unknown id, an
 * out-of-range index or a nonsensical time is a **no-op that returns the same
 * object reference**, never a throw and never a partial mutation. Identity
 * matters — history compares by reference to decide whether anything happened,
 * so a command that changed nothing must not produce a new object.
 */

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
  const next = fn(project.clips[index]!)
  if (next === project.clips[index]) return project
  return { ...project, clips: replaceAt(project.clips, index, next) }
}

function patchOverlay(
  project: VideoProject,
  id: string,
  fn: (overlay: VideoOverlay) => VideoOverlay,
): VideoProject {
  const index = project.overlays.findIndex((o) => o.id === id)
  if (index === -1) return project
  const next = fn(project.overlays[index]!)
  if (next === project.overlays[index]) return project
  return { ...project, overlays: replaceAt(project.overlays, index, next) }
}

function patchAudio(
  project: VideoProject,
  id: string,
  fn: (item: AudioItem) => AudioItem,
): VideoProject {
  const index = project.audio.findIndex((a) => a.id === id)
  if (index === -1) return project
  const next = fn(project.audio[index]!)
  if (next === project.audio[index]) return project
  return { ...project, audio: replaceAt(project.audio, index, next) }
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
      const clips = project.clips.slice()
      clips.splice(insertionIndex(clips.length, command.at), 0, command.clip)
      return { ...project, clips }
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
      return patchClip(project, command.id, (clip) => {
        // The window is re-clamped against the *new* source: a shorter
        // replacement must not leave a trim pointing past its end.
        const next = { ...clip, source: command.source, metadata: command.metadata }
        const { sourceIn, sourceOut } = clampTrim(next, {})
        return { ...next, sourceIn, sourceOut }
      })

    case 'clip/trim':
      return patchClip(project, command.id, (clip) => {
        const { sourceIn, sourceOut } = clampTrim(clip, command)
        if (sourceIn === clip.sourceIn && sourceOut === clip.sourceOut) return clip
        return { ...clip, sourceIn, sourceOut }
      })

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
      return { ...project, clips }
    }

    case 'clip/patch':
      return patchClip(project, command.id, (clip) => {
        const next: VideoClip = { ...clip, ...command.patch, id: clip.id, kind: clip.kind }
        // A patch may carry a trim or a speed; both go through the same clamps
        // as their dedicated commands, so there is no way in that skips them.
        const { sourceIn, sourceOut } = clampTrim(next, {
          sourceIn: next.sourceIn,
          sourceOut: next.sourceOut,
        })
        const speed = Number.isFinite(next.speed) && next.speed > 0 ? next.speed : clip.speed
        return { ...next, sourceIn, sourceOut, speed }
      })

    // ── overlays ───────────────────────────────────────────────────────────
    case 'overlay/add': {
      const overlays = project.overlays.slice()
      overlays.splice(insertionIndex(overlays.length, command.at), 0, command.overlay)
      return { ...project, overlays }
    }

    case 'overlay/remove': {
      const overlays = project.overlays.filter((o) => o.id !== command.id)
      return overlays.length === project.overlays.length ? project : { ...project, overlays }
    }

    case 'overlay/move':
      return patchOverlay(project, command.id, (overlay) => {
        const start = startOf(command.start)
        if (start === null || start === overlay.start) return overlay
        return { ...overlay, start }
      })

    case 'overlay/trim':
      return patchOverlay(project, command.id, (overlay) => {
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
      })

    case 'overlay/patch':
      return patchOverlay(project, command.id, (overlay) => ({
        ...overlay,
        ...command.patch,
        id: overlay.id,
        type: overlay.type,
      }))

    // ── audio ──────────────────────────────────────────────────────────────
    case 'audio/add': {
      const audio = project.audio.slice()
      audio.splice(insertionIndex(audio.length, command.at), 0, command.item)
      return { ...project, audio }
    }

    case 'audio/remove': {
      const audio = project.audio.filter((a) => a.id !== command.id)
      return audio.length === project.audio.length ? project : { ...project, audio }
    }

    case 'audio/move':
      return patchAudio(project, command.id, (item) => {
        const start = startOf(command.start)
        if (start === null || start === item.start) return item
        return { ...item, start }
      })

    case 'audio/trim':
      return patchAudio(project, command.id, (item) => {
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
      })

    case 'audio/patch':
      return patchAudio(project, command.id, (item) => ({
        ...item,
        ...command.patch,
        id: item.id,
        kind: item.kind,
      }))

    // ── project ────────────────────────────────────────────────────────────
    case 'project/patch':
      return { ...project, ...command.patch }

    // History is applied by the history machine, not here — the reducer only
    // knows how to change a project, never how to remember one.
    default:
      return project
  }
}
