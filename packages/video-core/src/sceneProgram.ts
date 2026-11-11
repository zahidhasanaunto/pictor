import { animatedFrameBoundaries } from './animatedImage'
import { layout, projectDuration } from './timeline'
import { resolveVideoScene, VIDEO_SCENE_VERSION, type ResolveSceneOptions, type SceneCommand } from './scene'
import type { Micros } from './time'
import type { VideoProject } from './types'

/**
 * A project compiled to **timestamped segments**.
 *
 * The V3.3c spike transported one resolved scene per export, which is fine for a
 * gate and wrong for a product: a timeline resolves to a different scene at
 * every instant, and sending one per frame would be tens of thousands of
 * documents. Reimplementing project timing natively to avoid that is the second
 * interpreter by another route.
 *
 * So the resolver compiles instead. A project's *scene structure* changes only
 * at clip placements and overlay start/end times — static positions that move
 * only when the project is edited — so the program is as long as the number of
 * distinct scenes, never the number of frames. It is computed once per export
 * and it does not depend on frame rate at all.
 *
 * ## What a backend does with it
 *
 * Finds the segment whose `[fromUs, toUs)` contains a presentation timestamp,
 * by **binary search over sorted intervals**. That is a lookup, not an
 * interpretation: a backend learns which interval a timestamp falls in and
 * nothing whatever about trims, speeds, seams or overlay spans.
 *
 * ## Time is still an execution input
 *
 * A segment carries the commands valid *throughout* it, and the current
 * presentation time is passed separately at execution. A renderer that animates
 * within a segment therefore still can, without the compiler emitting a segment
 * per frame to describe it.
 *
 * @experimental
 */

/** The program schema this build produces and accepts. @experimental */
export const VIDEO_SCENE_PROGRAM_VERSION = 2

/** @experimental */
export interface VideoSceneSegment {
  /** Inclusive start, in project microseconds. */
  fromUs: Micros
  /** **Exclusive** end. Half-open, so adjacent segments cannot both claim an instant. */
  toUs: Micros
  /** The commands valid for every instant in `[fromUs, toUs)`. */
  commands: readonly SceneCommand[]
}

/** @experimental */
export interface VideoSceneProgram {
  version: number
  /** Project coordinates. Placement is expressed in this space throughout. */
  projectSize: { width: number; height: number }
  /** Total timeline length, so a backend can range-check without arithmetic. */
  durationUs: Micros
  /**
   * Sorted, contiguous, half-open, gap-free.
   *
   * Empty only for a project with no duration. Every other program covers
   * `[0, durationUs)` exactly once.
   */
  segments: readonly VideoSceneSegment[]
}

/**
 * Every instant at which the scene's structure can change.
 *
 * Clip placements and overlay spans, deduplicated, clamped, sorted. Nothing
 * else: a clip's *content* changes continuously and its *identity* does not, and
 * only identity decides a segment.
 */
function boundariesOf(
  project: VideoProject,
  durationUs: Micros,
  schedules: ResolveSceneOptions['animatedSchedules'],
): number[] {
  const seen: Record<string, true> = {}
  const out: number[] = []
  const add = (t: number) => {
    if (!Number.isFinite(t)) return
    const clamped = Math.max(0, Math.min(durationUs, Math.round(t)))
    const key = String(clamped)
    if (seen[key] === true) return
    seen[key] = true
    out.push(clamped)
  }
  add(0)
  for (const placement of layout(project)) {
    add(placement.start)
    add(placement.end)
  }
  for (const overlay of project.overlays) {
    add(overlay.start)
    add(overlay.start + overlay.duration)
    const schedule = schedules?.[overlay.id]
    if (schedule) {
      const end = Math.min(durationUs, overlay.start + overlay.duration)
      for (const boundary of animatedFrameBoundaries(schedule, overlay.start, end)) {
        add(boundary)
      }
    }
  }
  add(durationUs)
  out.sort((a, b) => a - b)
  return out
}

/**
 * Whether two command lists mean the same thing.
 *
 * Structural, not referential: the compiler resolves each segment
 * independently, so equal payloads are never the same object. Used only to
 * merge *adjacent* segments — merging non-adjacent ones would create a gap.
 */
function sameCommands(a: readonly SceneCommand[], b: readonly SceneCommand[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    if (JSON.stringify(a[i]) !== JSON.stringify(b[i])) return false
  }
  return true
}

/**
 * Compile `project` into a scene program.
 *
 * Pure: no clock, no cache, no device, and no frame rate. The same project
 * always gives the same program, and the program's length depends on how many
 * distinct scenes the project has rather than on how many frames will be
 * encoded.
 *
 * @experimental
 */
export function compileVideoSceneProgram(
  project: VideoProject,
  options: ResolveSceneOptions = {},
): VideoSceneProgram {
  const durationUs = projectDuration(project)
  const projectSize = { width: project.size.width, height: project.size.height }
  if (!(durationUs > 0)) {
    return { version: VIDEO_SCENE_PROGRAM_VERSION, projectSize, durationUs: 0, segments: [] }
  }

  const edges = boundariesOf(project, durationUs, options.animatedSchedules)
  const segments: VideoSceneSegment[] = []
  for (let i = 0; i < edges.length - 1; i += 1) {
    const fromUs = edges[i]!
    const toUs = edges[i + 1]!
    // Deduplication already removed equal edges; this guards the case where
    // rounding collapsed two distinct ones.
    if (toUs <= fromUs) continue
    /*
      Resolved at the segment's start.

      Valid for the whole interval because the interval was cut at every instant
      the structure could change — which is what makes one scene stand for many
      frames without any of them being resolved.
    */
    const scene = resolveVideoScene(project, fromUs, options)
    const previous = segments[segments.length - 1]
    if (previous && previous.toUs === fromUs && sameCommands(previous.commands, scene.commands)) {
      // Adjacent and identical: one segment, not two. Only adjacent ones may
      // merge — joining across a gap would claim time the project does not have.
      segments[segments.length - 1] = { fromUs: previous.fromUs, toUs, commands: previous.commands }
      continue
    }
    segments.push({ fromUs, toUs, commands: scene.commands })
  }

  return { version: VIDEO_SCENE_PROGRAM_VERSION, projectSize, durationUs, segments }
}

/**
 * The segment containing `timeUs`, by binary search.
 *
 * The whole selection rule, and deliberately trivial: a backend implementing
 * this has learned nothing about the project. Returns `-1` when the time falls
 * outside the program.
 *
 * @experimental
 */
export function segmentIndexAt(program: VideoSceneProgram, timeUs: Micros): number {
  'worklet'
  const segments = program.segments
  let lo = 0
  let hi = segments.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const segment = segments[mid]!
    if (timeUs < segment.fromUs) hi = mid - 1
    else if (timeUs >= segment.toUs) lo = mid + 1
    else return mid
  }
  return -1
}

/** What is wrong with a program, or an empty list. @experimental */
export function validateSceneProgram(program: VideoSceneProgram): string[] {
  const problems: string[] = []
  if (program.version !== VIDEO_SCENE_PROGRAM_VERSION) {
    problems.push(`version ${program.version} is not ${VIDEO_SCENE_PROGRAM_VERSION}`)
  }
  const segments = program.segments
  if (segments.length === 0) {
    if (program.durationUs > 0) problems.push('no segments for a non-empty project')
    return problems
  }
  if (segments[0]!.fromUs !== 0) problems.push(`first segment starts at ${segments[0]!.fromUs}, not 0`)
  const last = segments[segments.length - 1]!
  if (last.toUs !== program.durationUs) {
    problems.push(`last segment ends at ${last.toUs}, not ${program.durationUs}`)
  }
  for (let i = 0; i < segments.length; i += 1) {
    const s = segments[i]!
    if (!(s.toUs > s.fromUs)) problems.push(`segment ${i} is empty or inverted`)
    if (i > 0) {
      const previous = segments[i - 1]!
      if (s.fromUs < previous.toUs) problems.push(`segment ${i} overlaps ${i - 1}`)
      if (s.fromUs > previous.toUs) problems.push(`gap between segments ${i - 1} and ${i}`)
    }
  }
  return problems
}

/** The scene schema segments carry, for a backend to check. @experimental */
export const VIDEO_SCENE_PROGRAM_SCENE_VERSION = VIDEO_SCENE_VERSION
