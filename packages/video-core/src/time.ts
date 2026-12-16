/**
 * Timeline time.
 *
 * Integer **microseconds**, never floating-point seconds. A timeline is built by
 * adding durations together thousands of times — trimming, rippling, splitting —
 * and binary floating point cannot represent most decimal second values exactly,
 * so those additions accumulate error until the picture no longer lands where
 * the audio says it should. Integers add exactly.
 *
 * Microseconds because they divide every frame rate anyone ships evenly enough
 * to matter: 1/30 s is 33333⅓ µs, 1/29.97 is 33366⅔ — both under a microsecond
 * of residue per frame, and the residue never compounds because frame positions
 * are computed from an index rather than accumulated.
 */

/** A point on the timeline, or a length of it, in integer microseconds. */
export type Micros = number

/** Microseconds in a second. The timeline's base unit conversion. */
export const MICROS_PER_SECOND = 1_000_000
/** Microseconds in a millisecond, for platforms that report milliseconds. */
export const MICROS_PER_MILLISECOND = 1_000

/** The largest timeline we accept: 24 hours. Beyond this something is wrong. */
export const MAX_TIMELINE_MICROS = 24 * 60 * 60 * MICROS_PER_SECOND

/**
 * Whether a value is usable as timeline time.
 *
 * Rejects non-integers explicitly. A fractional microsecond is not "nearly
 * right" — it is the first step of the drift this whole module exists to
 * prevent, so it fails loudly at the boundary rather than quietly downstream.
 */
export function isMicros(value: unknown): value is Micros {
  return typeof value === 'number' && Number.isSafeInteger(value)
}

/** Whether a value is a usable duration: a non-negative, bounded integer. */
export function isDuration(value: unknown): value is Micros {
  return isMicros(value) && value >= 0 && value <= MAX_TIMELINE_MICROS
}

/**
 * Seconds to microseconds, rounded once at the boundary.
 *
 * For turning a host's decoded metadata into timeline time. Rounding happens
 * *here*, once, rather than anywhere downstream — which is what keeps a single
 * conversion error from becoming a growing one.
 */
export function secondsToMicros(seconds: number): Micros {
  if (!Number.isFinite(seconds)) return 0
  return Math.round(seconds * MICROS_PER_SECOND)
}

/** Microseconds to seconds, for display and for handing to a platform API. */
export function microsToSeconds(micros: Micros): number {
  return micros / MICROS_PER_SECOND
}

/**
 * The exact start of frame `index` at `fps`, without accumulating.
 *
 * Computed from the index rather than by adding a frame duration repeatedly, so
 * frame 30000 of a 29.97 timeline is exactly where it should be instead of a
 * second adrift.
 */
export function frameToMicros(index: number, fps: number): Micros {
  if (!Number.isFinite(fps) || fps <= 0 || !Number.isFinite(index)) return 0
  return Math.round((index * MICROS_PER_SECOND) / fps)
}

/** The frame containing `micros` at `fps`. */
export function microsToFrame(micros: Micros, fps: number): number {
  if (!Number.isFinite(fps) || fps <= 0) return 0
  return Math.floor((micros * fps) / MICROS_PER_SECOND)
}

/** Constrain to a range, clamping non-integers into integers. */
export function clampMicros(value: number, min: Micros, max: Micros): Micros {
  'worklet'
  if (!Number.isFinite(value)) return min
  return Math.max(min, Math.min(max, Math.round(value)))
}

/**
 * Format as `m:ss.mmm`, for a readout or a test failure message.
 *
 * Never used as a value — it is lossy by design, showing milliseconds where the
 * model holds microseconds.
 */
/*
  Duplicated on the UI runtime as `formatMicrosWorklet` in `@pictor-sdk/video-ui`,
  because a worklet cannot call into this package and the trim badge updates
  while a drag is in flight. Change one, change the other; `trimVisual.test.ts`
  holds them together. See "Duplicated boundary logic" in docs/MILESTONES.md.
*/
export function formatMicros(micros: Micros): string {
  const sign = micros < 0 ? '-' : ''
  const total = Math.abs(micros)
  const minutes = Math.floor(total / (60 * MICROS_PER_SECOND))
  const seconds = Math.floor((total % (60 * MICROS_PER_SECOND)) / MICROS_PER_SECOND)
  const millis = Math.floor((total % MICROS_PER_SECOND) / MICROS_PER_MILLISECOND)
  return `${sign}${minutes}:${String(seconds).padStart(2, '0')}.${String(millis).padStart(3, '0')}`
}
