import { isDuration, isMicros, MAX_TIMELINE_MICROS } from './time'
import { MIN_CLIP_MICROS } from './timeline'
import { type AudioItem, type VideoClip, type VideoOverlay, type VideoProject } from './types'

/**
 * Structural validation of a project.
 *
 * Returns findings rather than throwing, so a host can show what is wrong with
 * an imported project instead of only that it failed. `deserialize` throws on
 * the same findings, because a project it cannot vouch for should not become a
 * live document.
 *
 * @experimental
 */

export interface ValidationIssue {
  /** Dotted path to the offending value, e.g. `clips[2].sourceOut`. */
  path: string
  message: string
}

const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const isNormalized = (v: unknown): v is number => isFiniteNumber(v) && v >= 0 && v <= 1

function checkTime(value: unknown, path: string, issues: ValidationIssue[]): void {
  if (!isMicros(value)) {
    // Named explicitly because this is the invariant most likely to be violated
    // by a host converting from seconds.
    issues.push({ path, message: 'must be an integer number of microseconds' })
  } else if (value < 0 || value > MAX_TIMELINE_MICROS) {
    issues.push({ path, message: `must be within 0..${MAX_TIMELINE_MICROS} µs` })
  }
}

function checkTransform(transform: unknown, path: string, issues: ValidationIssue[]): void {
  const t = transform as Record<string, unknown> | undefined
  if (!t || typeof t !== 'object') {
    issues.push({ path, message: 'missing transform' })
    return
  }
  for (const key of ['x', 'y'] as const) {
    if (!isFiniteNumber(t[key])) issues.push({ path: `${path}.${key}`, message: 'must be a number' })
  }
  if (!isFiniteNumber(t.scale) || (t.scale as number) <= 0) {
    issues.push({ path: `${path}.scale`, message: 'must be a positive number' })
  }
  if (!isFiniteNumber(t.rotation)) {
    issues.push({ path: `${path}.rotation`, message: 'must be a number in radians' })
  }
}

function checkClip(clip: VideoClip, index: number, issues: ValidationIssue[]): void {
  const at = `clips[${index}]`
  if (!clip.id) issues.push({ path: `${at}.id`, message: 'missing id' })
  if (clip.kind !== 'video' && clip.kind !== 'photo') {
    issues.push({ path: `${at}.kind`, message: "must be 'video' or 'photo'" })
  }
  checkTime(clip.sourceIn, `${at}.sourceIn`, issues)
  checkTime(clip.sourceOut, `${at}.sourceOut`, issues)
  if (isMicros(clip.sourceIn) && isMicros(clip.sourceOut)) {
    if (clip.sourceOut - clip.sourceIn < MIN_CLIP_MICROS) {
      issues.push({ path: at, message: `shorter than the ${MIN_CLIP_MICROS} µs minimum` })
    }
    const limit = clip.metadata?.duration
    if (isDuration(limit) && clip.sourceOut > limit) {
      issues.push({ path: `${at}.sourceOut`, message: 'trimmed past the end of its source' })
    }
  }
  if (!isFiniteNumber(clip.speed) || clip.speed <= 0) {
    issues.push({ path: `${at}.speed`, message: 'must be a positive number' })
  }
  if (!isNormalized(clip.opacity)) {
    issues.push({ path: `${at}.opacity`, message: 'must be within 0..1' })
  }
  checkTransform(clip.transform, `${at}.transform`, issues)
}

function checkOverlay(overlay: VideoOverlay, index: number, issues: ValidationIssue[]): void {
  const at = `overlays[${index}]`
  if (!overlay.id) issues.push({ path: `${at}.id`, message: 'missing id' })
  if (!overlay.type) issues.push({ path: `${at}.type`, message: 'missing type' })
  checkTime(overlay.start, `${at}.start`, issues)
  checkTime(overlay.duration, `${at}.duration`, issues)
  if (isMicros(overlay.duration) && overlay.duration <= 0) {
    issues.push({ path: `${at}.duration`, message: 'must be greater than zero' })
  }
  if (!isNormalized(overlay.opacity)) {
    issues.push({ path: `${at}.opacity`, message: 'must be within 0..1' })
  }
  checkTransform(overlay.transform, `${at}.transform`, issues)
}

function checkAudio(item: AudioItem, index: number, issues: ValidationIssue[]): void {
  const at = `audio[${index}]`
  if (!item.id) issues.push({ path: `${at}.id`, message: 'missing id' })
  checkTime(item.start, `${at}.start`, issues)
  checkTime(item.sourceIn, `${at}.sourceIn`, issues)
  checkTime(item.sourceOut, `${at}.sourceOut`, issues)
  if (isMicros(item.sourceIn) && isMicros(item.sourceOut) && item.sourceOut < item.sourceIn) {
    issues.push({ path: at, message: 'sourceOut precedes sourceIn' })
  }
  if (!isNormalized(item.gain)) issues.push({ path: `${at}.gain`, message: 'must be within 0..1' })
}

/** Every structural problem with a project. Empty means it is usable. */
export function validateProject(project: VideoProject): ValidationIssue[] {
  const issues: ValidationIssue[] = []
  if (!project || typeof project !== 'object') {
    return [{ path: '', message: 'not an object' }]
  }
  if (!project.id) issues.push({ path: 'id', message: 'missing id' })
  const size = project.size
  if (!size || !isFiniteNumber(size.width) || !isFiniteNumber(size.height) || size.width <= 0 || size.height <= 0) {
    issues.push({ path: 'size', message: 'must be a positive width and height' })
  }
  if (!isFiniteNumber(project.fps) || project.fps <= 0) {
    issues.push({ path: 'fps', message: 'must be a positive number' })
  }
  if (!Array.isArray(project.clips)) issues.push({ path: 'clips', message: 'must be an array' })
  else project.clips.forEach((clip, i) => checkClip(clip, i, issues))
  if (!Array.isArray(project.overlays)) issues.push({ path: 'overlays', message: 'must be an array' })
  else project.overlays.forEach((o, i) => checkOverlay(o, i, issues))
  if (!Array.isArray(project.audio)) issues.push({ path: 'audio', message: 'must be an array' })
  else project.audio.forEach((a, i) => checkAudio(a, i, issues))

  const ids = new Set<string>()
  for (const [kind, list] of [
    ['clips', project.clips],
    ['overlays', project.overlays],
    ['audio', project.audio],
  ] as const) {
    if (!Array.isArray(list)) continue
    list.forEach((item, i) => {
      // Ids must be unique across the whole project, not merely within a list:
      // every command addresses items by id alone.
      if (item?.id && ids.has(item.id)) {
        issues.push({ path: `${kind}[${i}].id`, message: `duplicate id "${item.id}"` })
      }
      if (item?.id) ids.add(item.id)
    })
  }
  return issues
}

/** Whether a project is structurally usable. */
export function isValidProject(project: VideoProject): boolean {
  return validateProject(project).length === 0
}

/** How long a duration is, as a readable string, for a validation message. */
export function describeIssues(issues: readonly ValidationIssue[]): string {
  return issues.map((i) => `${i.path || '<root>'}: ${i.message}`).join('; ')
}
