import { clampMicros, isDuration, MICROS_PER_SECOND, type Micros } from './time'
import {
  type AudioItem,
  type DurationPolicy,
  type VideoClip,
  type VideoOverlay,
  type VideoProject,
} from './types'

/**
 * Timeline arithmetic.
 *
 * Pure functions over a project: where each clip sits, how long the whole thing
 * runs, what is on screen at a given moment, and how a source time maps to a
 * timeline time and back. Everything here is integer microseconds in and out.
 *
 * A clip stores its window into its *source*, not its position on the timeline.
 * Position is derived — which is what makes trimming and reordering ripple
 * correctly instead of needing every later clip rewritten.
 */

/** The lower bound on a clip: shorter than this is a glitch, not an edit. */
export const MIN_CLIP_MICROS = 1_000

/** The window a clip takes from its source, before speed is applied. */
export function sourceDuration(clip: VideoClip): Micros {
  return Math.max(0, clip.sourceOut - clip.sourceIn)
}

/**
 * How long a clip occupies on the timeline.
 *
 * Speed divides: a two-second window at 2× fills one second. Rounded once,
 * here, so a speed change cannot leak a fraction into the timeline.
 */
export function clipDuration(clip: VideoClip): Micros {
  const speed = Number.isFinite(clip.speed) && clip.speed > 0 ? clip.speed : 1
  return Math.round(sourceDuration(clip) / speed)
}

/** Where each clip starts and ends on the timeline, in order. */
export interface ClipPlacement {
  clip: VideoClip
  index: number
  start: Micros
  end: Micros
}

/**
 * Lay the sequence out on the timeline.
 *
 * The single place clip positions are computed. Anything that needs to know
 * where a clip *is* asks this rather than accumulating durations itself, so
 * there is one definition of the layout and no second one to disagree with it.
 */
export function layout(project: VideoProject): ClipPlacement[] {
  const out: ClipPlacement[] = []
  let cursor = 0
  project.clips.forEach((clip, index) => {
    const end = cursor + clipDuration(clip)
    out.push({ clip, index, start: cursor, end })
    cursor = end
  })
  return out
}

/** How long the primary sequence runs. */
export function sequenceDuration(project: VideoProject): Micros {
  return project.clips.reduce((total, clip) => total + clipDuration(clip), 0)
}

/** What a project without a stated policy means. The Reels behaviour. */
export const DEFAULT_DURATION_POLICY: DurationPolicy = 'sequence'

/** The policy in force for a project, resolving the default. */
export function durationPolicyOf(project: VideoProject): DurationPolicy {
  return project.durationPolicy === 'extend' || project.durationPolicy === 'sequence'
    ? project.durationPolicy
    : DEFAULT_DURATION_POLICY
}

/**
 * How long the whole project runs, under its {@link DurationPolicy}.
 *
 * Under the default `'sequence'` policy the visual sequence is authoritative and
 * this is exactly {@link sequenceDuration}: attaching a three-minute song to a
 * ten-second cut gives a ten-second video, not a long black tail. That is what a
 * Reels-style composer does, and the previous behaviour — max over everything —
 * quietly made "add music" a destructive edit to the length of the piece.
 *
 * Under `'extend'`, a voice-over or an end card that outlasts the footage is
 * part of the piece and the project runs to the last item of any kind.
 */
export function projectDuration(project: VideoProject): Micros {
  const sequence = sequenceDuration(project)
  if (durationPolicyOf(project) === 'sequence') return sequence
  let end = sequence
  for (const overlay of project.overlays) end = Math.max(end, overlay.start + overlay.duration)
  for (const item of project.audio) end = Math.max(end, item.start + audioDuration(item))
  return end
}

/** How long a sound occupies on the timeline. */
export function audioDuration(item: AudioItem): Micros {
  return Math.max(0, item.sourceOut - item.sourceIn)
}

/**
 * The clip playing at `time`, and where in its source to read.
 *
 * The boundary rule is half-open — `[start, end)` — so a clip ending exactly
 * where the next begins hands over cleanly instead of both claiming the frame
 * or neither doing. The final instant of the timeline is the one exception, so
 * seeking to the very end shows the last frame rather than nothing.
 */
export interface PlayheadClip {
  placement: ClipPlacement
  /** Where to read in the clip's source, accounting for trim and speed. */
  sourceTime: Micros
}

/**
 * How far back from `sourceOut` the final instant reads, when the source does
 * not say its frame rate. Shorter than one frame at any plausible rate, so it
 * cannot skip a frame, and coarse enough to survive integer rounding.
 */
export const LAST_FRAME_FALLBACK_MICROS = 1_000

/**
 * The last source timestamp that is actually inside a clip's window.
 *
 * `sourceOut` is an **exclusive** bound everywhere else in this package, so
 * handing it to a decoder asks for a frame the trim excludes — which returns
 * either nothing or a frame the user trimmed away. One frame back is the last
 * one the clip really contains.
 */
function lastFrameOf(clip: VideoClip): Micros {
  const fps = clip.metadata.fps
  const step =
    typeof fps === 'number' && Number.isFinite(fps) && fps > 0
      ? Math.round(MICROS_PER_SECOND / fps)
      : LAST_FRAME_FALLBACK_MICROS
  // A clip shorter than one frame still has a first frame; never step past it.
  return Math.max(clip.sourceIn, clip.sourceOut - Math.max(1, step))
}

/** The clip under the playhead, or null when the timeline is empty. */
export function clipAt(project: VideoProject, time: Micros): PlayheadClip | null {
  const placements = layout(project)
  if (placements.length === 0) return null
  const total = placements[placements.length - 1]!.end
  const t = clampMicros(time, 0, total)

  for (const placement of placements) {
    const isLast = placement === placements[placements.length - 1]
    const atFinalInstant = isLast && t === placement.end
    const within = t >= placement.start && (t < placement.end || atFinalInstant)
    if (!within) continue
    // The final instant is the one exception to the half-open rule, so that
    // seeking to the end shows the last frame rather than nothing. It must
    // resolve to a frame that exists — see `lastFrameOf`.
    const sourceTime = atFinalInstant ? lastFrameOf(placement.clip) : timelineToSource(placement, t)
    return { placement, sourceTime }
  }
  return null
}

/**
 * Timeline time → source time for a placed clip.
 *
 * The inverse of {@link sourceToTimeline}, and tested as such: a round trip
 * must land back where it started for every point in the clip.
 */
export function timelineToSource(placement: ClipPlacement, time: Micros): Micros {
  const { clip } = placement
  const speed = Number.isFinite(clip.speed) && clip.speed > 0 ? clip.speed : 1
  const offset = Math.max(0, time - placement.start)
  return clip.sourceIn + Math.round(offset * speed)
}

/** Source time → timeline time for a placed clip. */
export function sourceToTimeline(placement: ClipPlacement, sourceTime: Micros): Micros {
  const { clip } = placement
  const speed = Number.isFinite(clip.speed) && clip.speed > 0 ? clip.speed : 1
  const offset = Math.max(0, sourceTime - clip.sourceIn)
  return placement.start + Math.round(offset / speed)
}

/**
 * Everything on screen or audible at `time`.
 *
 * One pass for a renderer or a player to consume, using the same half-open
 * boundary rule as {@link clipAt} so nothing appears for a single frame at a
 * seam.
 */
export interface ActiveItems {
  clip: PlayheadClip | null
  overlays: VideoOverlay[]
  audio: Array<{ item: AudioItem; sourceTime: Micros }>
}

/** Everything visible or audible at `time`, in one pass. */
export function activeAt(project: VideoProject, time: Micros): ActiveItems {
  const t = Math.max(0, Math.round(time))
  const overlays = project.overlays.filter(
    (o) => t >= o.start && t < o.start + o.duration,
  )
  const audio: ActiveItems['audio'] = []
  for (const item of project.audio) {
    const length = audioDuration(item)
    if (t >= item.start && t < item.start + length) {
      audio.push({ item, sourceTime: item.sourceIn + (t - item.start) })
    }
  }
  return { clip: clipAt(project, t), overlays, audio }
}

/**
 * A trim, clamped to what the source and the model allow.
 *
 * Returns the window rather than applying it, so the reducer stays a thin
 * dispatch over decisions made here and testable without a project.
 *
 * Three rules: the window stays inside the source when its duration is known;
 * `in` never passes `out`; and what remains is at least {@link MIN_CLIP_MICROS},
 * because a zero-length clip is a rendering puzzle rather than an edit.
 */
export function clampTrim(
  clip: VideoClip,
  next: { sourceIn?: Micros; sourceOut?: Micros },
): { sourceIn: Micros; sourceOut: Micros } {
  const limit = clip.metadata.duration
  const hardMax = isDuration(limit) ? limit : Number.MAX_SAFE_INTEGER
  let sourceIn = isDuration(next.sourceIn) ? next.sourceIn : clip.sourceIn
  let sourceOut = isDuration(next.sourceOut) ? next.sourceOut : clip.sourceOut

  sourceIn = clampMicros(sourceIn, 0, hardMax)
  sourceOut = clampMicros(sourceOut, 0, hardMax)

  if (sourceOut - sourceIn < MIN_CLIP_MICROS) {
    // Whichever edge moved is the one that gives way, so the other stays where
    // the user put it.
    if (next.sourceIn !== undefined) {
      sourceIn = Math.max(0, Math.min(sourceIn, sourceOut - MIN_CLIP_MICROS))
    } else {
      sourceOut = Math.min(hardMax, Math.max(sourceOut, sourceIn + MIN_CLIP_MICROS))
    }
    // Extending `out` can hit the end of the source — a clip trimmed to 5s..8s
    // whose source is replaced by a 2s one has both edges clamped to 2s, and
    // there is no room ahead. Give way at the other edge instead, and report
    // failure when the source cannot hold a clip at all.
    if (sourceOut - sourceIn < MIN_CLIP_MICROS) {
      sourceIn = Math.max(0, sourceOut - MIN_CLIP_MICROS)
    }
  }
  return { sourceIn, sourceOut }
}

/** Whether a source is long enough to hold a clip at all. */
export function canHoldClip(metadata: { duration?: Micros }): boolean {
  const limit = metadata.duration
  return !isDuration(limit) || limit >= MIN_CLIP_MICROS
}

/**
 * Where a split lands in a clip's source, or `null` if it cannot happen.
 *
 * `at` is a **timeline** time. A split too near either edge is refused rather
 * than nudged: silently producing a 1 ms sliver the user did not ask for is
 * worse than doing nothing.
 */
export function splitPoint(
  project: VideoProject,
  clipId: string,
  at: Micros,
): { placement: ClipPlacement; sourceTime: Micros } | null {
  const placement = layout(project).find((p) => p.clip.id === clipId)
  if (!placement) return null
  const sourceTime = timelineToSource(placement, at)
  const { clip } = placement
  if (at <= placement.start || at >= placement.end) return null
  if (sourceTime - clip.sourceIn < MIN_CLIP_MICROS) return null
  if (clip.sourceOut - sourceTime < MIN_CLIP_MICROS) return null
  return { placement, sourceTime }
}
