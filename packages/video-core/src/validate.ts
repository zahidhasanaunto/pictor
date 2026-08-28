import { isJsonValue } from './json'
import { VIDEO_SCHEMA_VERSION } from './project'
import { isDuration, isMicros, MAX_TIMELINE_MICROS } from './time'
import { audioDuration, MIN_CLIP_MICROS, projectDuration } from './timeline'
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

/**
 * How far outside the canvas a normalized coordinate may sit.
 *
 * Not `0..1`: an item dragged half off the edge is a normal composition, and a
 * sticker anchored just outside the frame is a legitimate way to build a
 * transition. The bound exists to catch the mistake that actually happens —
 * storing **pixels** (`x: 540`) where normalized units belong — which every
 * value in this range excludes.
 */
const COORD_BOUND = 3

/** A positive width and height, whatever else the value claims to be. */
function isSize(value: unknown): boolean {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const size = value as Record<string, unknown>
  return (
    isFiniteNumber(size.width) &&
    isFiniteNumber(size.height) &&
    size.width > 0 &&
    size.height > 0
  )
}
const isPlacement = (v: unknown): v is number =>
  isFiniteNumber(v) && v >= -COORD_BOUND && v <= COORD_BOUND

/** A source duration, or undefined when the metadata is not a shape that has one. */
function asMetadataDuration(metadata: unknown): unknown {
  if (metadata === null || typeof metadata !== 'object' || Array.isArray(metadata)) return undefined
  return (metadata as Record<string, unknown>).duration
}

const NOT_JSON =
  'must be JSON — a native handle, function, Date, Map or BigInt cannot be persisted'

/**
 * A field that must be present *and* persistable.
 *
 * `undefined` is the case worth naming: it is not "no value", it is a key that
 * `JSON.stringify` **deletes**, so a clip with `source: undefined` round-trips
 * into a clip with no source at all. Lumping it in with the optional fields let
 * exactly that through both validation and the reducer's post-condition.
 *
 * `null` is fine and stays fine — it round-trips, and a host may mean it.
 */
function checkRequiredJson(value: unknown, path: string, issues: ValidationIssue[]): void {
  if (value === undefined) {
    issues.push({ path, message: 'is required and must not be undefined' })
    return
  }
  if (!isJsonValue(value)) issues.push({ path, message: NOT_JSON })
}

/** A field that may be absent, but must be persistable when it is there. */
function checkOptionalJson(value: unknown, path: string, issues: ValidationIssue[]): void {
  if (value === undefined) return
  if (!isJsonValue(value)) issues.push({ path, message: NOT_JSON })
}

function checkMetadata(metadata: unknown, path: string, issues: ValidationIssue[]): void {
  const m = asObject(metadata, path, 'a metadata object', issues)
  if (!m) return
  if (m.duration !== undefined && (!isMicros(m.duration) || (m.duration as number) < 0)) {
    issues.push({ path: `${path}.duration`, message: 'must be a non-negative integer µs' })
  }
  if (m.fps !== undefined && (!isFiniteNumber(m.fps) || m.fps <= 0)) {
    issues.push({ path: `${path}.fps`, message: 'must be a positive number' })
  }
  if (m.size !== undefined && !isSize(m.size)) {
    issues.push({ path: `${path}.size`, message: 'must be a positive width and height' })
  }
  if (m.hasAudio !== undefined && typeof m.hasAudio !== 'boolean') {
    issues.push({ path: `${path}.hasAudio`, message: 'must be a boolean' })
  }
}

function checkTime(value: unknown, path: string, issues: ValidationIssue[]): void {
  if (!isMicros(value)) {
    // Named explicitly because this is the invariant most likely to be violated
    // by a host converting from seconds.
    issues.push({ path, message: 'must be an integer number of microseconds' })
  } else if (value < 0 || value > MAX_TIMELINE_MICROS) {
    issues.push({ path, message: `must be within 0..${MAX_TIMELINE_MICROS} µs` })
  }
}

/**
 * A plain object, or a finding saying what arrived instead.
 *
 * The gate every nested validator goes through. They were previously typed
 * `(clip: VideoClip)` and read fields straight away, which is a claim about
 * what *should* arrive rather than a check on what does — so a document holding
 * `clips: [null]` threw a `TypeError` out through the very boundary that exists
 * to convert bad documents into findings.
 */
function asObject(
  value: unknown,
  path: string,
  what: string,
  issues: ValidationIssue[],
): Record<string, unknown> | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    issues.push({ path, message: `must be ${what}, not ${describeValue(value)}` })
    return null
  }
  return value as Record<string, unknown>
}

/** What a value is, for a finding a human has to act on. */
function describeValue(value: unknown): string {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'an array'
  return typeof value
}

function checkTransform(transform: unknown, path: string, issues: ValidationIssue[]): void {
  const t = asObject(transform, path, 'a transform object', issues)
  if (!t) return
  for (const key of ['x', 'y'] as const) {
    if (!isPlacement(t[key])) {
      issues.push({
        path: `${path}.${key}`,
        message: `must be normalized 0..1 against the canvas (within ±${COORD_BOUND})`,
      })
    }
  }
  if (!isFiniteNumber(t.scale) || (t.scale as number) <= 0) {
    issues.push({ path: `${path}.scale`, message: 'must be a positive number' })
  }
  if (!isFiniteNumber(t.rotation)) {
    issues.push({ path: `${path}.rotation`, message: 'must be a number in radians' })
  }
}

function checkClip(value: unknown, index: number, issues: ValidationIssue[]): void {
  const at = `clips[${index}]`
  const raw = asObject(value, at, 'a clip object', issues)
  if (!raw) return
  const clip = raw as unknown as VideoClip
  if (typeof clip.id !== 'string' || !clip.id) issues.push({ path: `${at}.id`, message: 'missing id' })
  if (clip.kind !== 'video' && clip.kind !== 'photo') {
    issues.push({ path: `${at}.kind`, message: "must be 'video' or 'photo'" })
  }
  checkTime(clip.sourceIn, `${at}.sourceIn`, issues)
  checkTime(clip.sourceOut, `${at}.sourceOut`, issues)
  if (isMicros(clip.sourceIn) && isMicros(clip.sourceOut)) {
    if (clip.sourceOut - clip.sourceIn < MIN_CLIP_MICROS) {
      issues.push({ path: at, message: `shorter than the ${MIN_CLIP_MICROS} µs minimum` })
    }
    const limit = asMetadataDuration(clip.metadata)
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
  checkMetadata(clip.metadata, `${at}.metadata`, issues)
  checkRequiredJson(raw.source, `${at}.source`, issues)
  checkOptionalJson(raw.meta, `${at}.meta`, issues)
  if (clip.muted !== undefined && typeof clip.muted !== 'boolean') {
    issues.push({ path: `${at}.muted`, message: 'must be a boolean' })
  }
}

function checkOverlay(value: unknown, index: number, issues: ValidationIssue[]): void {
  const at = `overlays[${index}]`
  const raw = asObject(value, at, 'an overlay object', issues)
  if (!raw) return
  const overlay = raw as unknown as VideoOverlay
  if (typeof overlay.id !== 'string' || !overlay.id) {
    issues.push({ path: `${at}.id`, message: 'missing id' })
  }
  if (typeof overlay.type !== 'string' || !overlay.type) {
    issues.push({ path: `${at}.type`, message: 'missing type' })
  }
  checkTime(overlay.start, `${at}.start`, issues)
  checkTime(overlay.duration, `${at}.duration`, issues)
  if (isMicros(overlay.duration) && overlay.duration <= 0) {
    issues.push({ path: `${at}.duration`, message: 'must be greater than zero' })
  }
  if (!isNormalized(overlay.opacity)) {
    issues.push({ path: `${at}.opacity`, message: 'must be within 0..1' })
  }
  checkTransform(overlay.transform, `${at}.transform`, issues)
  checkRequiredJson((raw as Record<string, unknown>).data, `${at}.data`, issues)
}

function checkAudio(value: unknown, index: number, issues: ValidationIssue[]): void {
  const at = `audio[${index}]`
  const raw = asObject(value, at, 'an audio object', issues)
  if (!raw) return
  const item = raw as unknown as AudioItem
  if (typeof item.id !== 'string' || !item.id) issues.push({ path: `${at}.id`, message: 'missing id' })
  checkTime(item.start, `${at}.start`, issues)
  checkTime(item.sourceIn, `${at}.sourceIn`, issues)
  checkTime(item.sourceOut, `${at}.sourceOut`, issues)
  if (isMicros(item.sourceIn) && isMicros(item.sourceOut) && item.sourceOut < item.sourceIn) {
    issues.push({ path: at, message: 'sourceOut precedes sourceIn' })
  }
  if (!isNormalized(item.gain)) issues.push({ path: `${at}.gain`, message: 'must be within 0..1' })
  checkMetadata(item.metadata, `${at}.metadata`, issues)
  checkRequiredJson(raw.source, `${at}.source`, issues)

  const limit = asMetadataDuration(item.metadata)
  if (isDuration(limit) && isMicros(item.sourceOut) && item.sourceOut > limit) {
    issues.push({ path: `${at}.sourceOut`, message: 'trimmed past the end of its source' })
  }
  for (const key of ['fadeIn', 'fadeOut'] as const) {
    const fade = item[key]
    if (fade === undefined) continue
    if (!isMicros(fade) || fade < 0) {
      issues.push({ path: `${at}.${key}`, message: 'must be a non-negative integer µs' })
    }
  }
  // Overlapping fades would each be scaling a gain the other has already
  // scaled, so the result depends on which the player applies first.
  const length = isMicros(item.sourceIn) && isMicros(item.sourceOut) ? audioDuration(item) : 0
  const fadeIn = isMicros(item.fadeIn) && item.fadeIn > 0 ? item.fadeIn : 0
  const fadeOut = isMicros(item.fadeOut) && item.fadeOut > 0 ? item.fadeOut : 0
  if (length > 0 && fadeIn + fadeOut > length) {
    issues.push({ path: at, message: 'fades are longer together than the sound itself' })
  }
}

function checkBackground(background: unknown, issues: ValidationIssue[]): void {
  const b = background as Record<string, unknown> | null
  if (!b || typeof b !== 'object') {
    issues.push({ path: 'background', message: 'missing background' })
    return
  }
  if (b.kind === 'transparent') return
  if (b.kind !== 'color') {
    issues.push({ path: 'background', message: "kind must be 'color' or 'transparent'" })
    return
  }
  // A renderer parses this; a colour name it does not know is a silent black
  // frame at export time rather than an error anyone sees.
  if (typeof b.color !== 'string' || !/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(b.color)) {
    issues.push({ path: 'background.color', message: 'must be a #rgb, #rrggbb or #rrggbbaa string' })
  }
}

/** Every structural problem with a project. Empty means it is usable. */
export function validateProject(project: VideoProject): ValidationIssue[] {
  const issues: ValidationIssue[] = []
  if (asObject(project, '', 'a project object', issues) === null) return issues
  if (typeof project.id !== 'string' || !project.id) {
    issues.push({ path: 'id', message: 'missing id' })
  }
  if (!isSize(project.size)) {
    issues.push({ path: 'size', message: 'must be a positive width and height' })
  }
  if (!isFiniteNumber(project.fps) || project.fps <= 0) {
    issues.push({ path: 'fps', message: 'must be a positive number' })
  }
  if (!Number.isInteger(project.schemaVersion) || (project.schemaVersion as number) < 1) {
    issues.push({ path: 'schemaVersion', message: 'must be a positive integer' })
  } else if (project.schemaVersion !== VIDEO_SCHEMA_VERSION) {
    // An un-migrated document is not a usable project. Naming it here means the
    // host learns it forgot to migrate, rather than meeting the consequences
    // later as a field the reducer does not understand.
    issues.push({
      path: 'schemaVersion',
      message: `must be ${VIDEO_SCHEMA_VERSION}; migrate the document before using it`,
    })
  }
  if (project.durationPolicy !== undefined && project.durationPolicy !== 'sequence' && project.durationPolicy !== 'extend') {
    issues.push({ path: 'durationPolicy', message: "must be 'sequence' or 'extend'" })
  }
  checkBackground(project.background, issues)
  checkOptionalJson(project.meta, 'meta', issues)
  const itemIssuesFrom = issues.length
  if (!Array.isArray(project.clips)) issues.push({ path: 'clips', message: 'must be an array' })
  else project.clips.forEach((clip, i) => checkClip(clip, i, issues))
  if (!Array.isArray(project.overlays)) issues.push({ path: 'overlays', message: 'must be an array' })
  else project.overlays.forEach((o, i) => checkOverlay(o, i, issues))
  if (!Array.isArray(project.audio)) issues.push({ path: 'audio', message: 'must be an array' })
  else project.audio.forEach((a, i) => checkAudio(a, i, issues))

  // Each item can be legal on its own while the timeline they form is not
  // addressable — no per-item check can see that. Measured against the
  // *effective* duration, so an `extend` project is judged on the sound or
  // overlay that actually decides where it ends.
  //
  // Only when every item already checked out: `projectDuration` reads fields
  // off each item, so running it over a list that is already known to hold
  // nonsense would crash the one function that must not, and an aggregate over
  // garbage would mean nothing anyway.
  if (issues.length === itemIssuesFrom && projectDuration(project) > MAX_TIMELINE_MICROS) {
    issues.push({
      path: 'clips',
      message: `runs past the ${MAX_TIMELINE_MICROS} µs timeline limit`,
    })
  }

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
