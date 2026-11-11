import type { Micros } from './time'

/**
 * Frame timing for an animated GIF, in integer microseconds.
 *
 * This is the one schedule every consumer uses: the still canvas, reel preview,
 * export planning and the native adapter all ask {@link animatedFrameAt} which
 * frame is visible. The file's loop count is ignored — an animation loops for as
 * long as its layer is visible — and a delay shorter than 20 ms is treated as
 * 100 ms, matching the common browser rule.
 *
 * @experimental
 */

/** Shortest frame delay, in microseconds. */
export const ANIMATED_MIN_FRAME_DELAY_US = 20_000

/** What a sub-20 ms delay is normalised to, in microseconds. */
export const ANIMATED_NORMALISED_FRAME_DELAY_US = 100_000

/** Maximum frames accepted in one animation. */
export const ANIMATED_MAX_FRAMES = 120

/** Maximum loop length accepted, in microseconds. */
export const ANIMATED_MAX_LOOP_US = 10_000_000

/** Total animated raster bytes one export may prepare. */
export const ANIMATED_RASTER_BUDGET_BYTES = 96 * 1024 * 1024

/** A normalised animated-image schedule. @experimental */
export interface AnimatedFrameSchedule {
  /** Intrinsic pixel size, when the source supplied it. */
  width?: number
  height?: number
  /** Number of frames; must equal the duration list's length. */
  frameCount: number
  /** Per-frame display duration in microseconds, in file order. */
  frameDurationsUs: readonly Micros[]
  /** Full loop duration in microseconds. */
  loopDurationUs: Micros
}

/** @experimental */
export type AnimatedScheduleFailure =
  | 'empty'
  | 'frame_count_mismatch'
  | 'non_positive_duration'
  | 'too_many_frames'
  | 'loop_too_long'

/** @experimental */
export type AnimatedScheduleResult =
  | { status: 'ready'; schedule: AnimatedFrameSchedule }
  | { status: 'invalid'; reason: AnimatedScheduleFailure }

/** @experimental */
export type GifScheduleResult =
  | { status: 'ready'; schedule: AnimatedFrameSchedule }
  | { status: 'invalid'; reason: AnimatedScheduleFailure | 'not_a_gif' | 'truncated' }

/** The stream has ended or is malformed at `at`. */
class GifTruncated extends Error {
  constructor() {
    super('truncated GIF')
    this.name = 'GifTruncated'
  }
}

function need(bytes: Uint8Array, at: number, length: number): number {
  if (at < 0 || at + length > bytes.length) throw new GifTruncated()
  return at + length
}

function u16(bytes: Uint8Array, at: number): number {
  need(bytes, at, 2)
  return bytes[at]! | (bytes[at + 1]! << 8)
}

function skipSubBlocks(bytes: Uint8Array, at: number): number {
  let cursor = at
  for (;;) {
    need(bytes, cursor, 1)
    const length = bytes[cursor]!
    cursor += 1
    if (length === 0) return cursor
    cursor = need(bytes, cursor, length)
  }
}

/**
 * Read the frame record structure of a GIF.
 *
 * Deliberately not a pixel decoder: it walks the block structure, records each
 * image block's graphic-control delay, and decides nothing about colour. The
 * real Skia decoder is the only pixel authority.
 *
 * @experimental
 */
export function parseGifFrameSchedule(bytes: Uint8Array): GifScheduleResult {
  if (bytes.length < 13) return { status: 'invalid', reason: 'not_a_gif' }
  const signature = String.fromCharCode(...bytes.subarray(0, 6))
  if (signature !== 'GIF87a' && signature !== 'GIF89a') {
    return { status: 'invalid', reason: 'not_a_gif' }
  }

  try {
    const width = u16(bytes, 6)
    const height = u16(bytes, 8)
    const packed = bytes[10]!
    let cursor = 13
    if ((packed & 0x80) !== 0) {
      cursor = need(bytes, cursor, 3 * 2 ** ((packed & 0x07) + 1))
    }

    const rawDelays: number[] = []
    let pendingDelayCs = 0
    for (;;) {
      need(bytes, cursor, 1)
      const marker = bytes[cursor]!
      cursor += 1
      if (marker === 0x3b) break
      if (marker === 0x21) {
        need(bytes, cursor, 1)
        const label = bytes[cursor]!
        cursor += 1
        if (label === 0xf9) {
          need(bytes, cursor, 1)
          const length = bytes[cursor]!
          cursor += 1
          if (length >= 4) {
            need(bytes, cursor, length)
            pendingDelayCs = bytes[cursor + 1]! | (bytes[cursor + 2]! << 8)
          }
          cursor = skipSubBlocks(bytes, cursor + length)
        } else {
          cursor = skipSubBlocks(bytes, cursor)
        }
        continue
      }
      if (marker !== 0x2c) return { status: 'invalid', reason: 'not_a_gif' }
      need(bytes, cursor, 9)
      const localPacked = bytes[cursor + 8]!
      cursor += 9
      if ((localPacked & 0x80) !== 0) {
        cursor = need(bytes, cursor, 3 * 2 ** ((localPacked & 0x07) + 1))
      }
      // LZW minimum code size, then compressed sub-blocks.
      cursor = need(bytes, cursor, 1)
      cursor = skipSubBlocks(bytes, cursor)
      rawDelays.push(pendingDelayCs)
      pendingDelayCs = 0
    }

    const durations = rawDelays.map(
      (centiseconds) =>
        (centiseconds * 10_000 < ANIMATED_MIN_FRAME_DELAY_US
          ? ANIMATED_NORMALISED_FRAME_DELAY_US
          : centiseconds * 10_000) as Micros,
    )
    const result = validateAnimatedFrameSchedule({
      width,
      height,
      frameCount: durations.length,
      frameDurationsUs: durations,
      loopDurationUs: durations.reduce((sum, value) => sum + value, 0) as Micros,
    })
    return result
  } catch (error) {
    if (error instanceof GifTruncated) return { status: 'invalid', reason: 'truncated' }
    return { status: 'invalid', reason: 'not_a_gif' }
  }
}

/**
 * Validate a schedule against the D-021 bounds.
 *
 * Normalisation is done by the producer (`parseGifFrameSchedule` or a host
 * adapter); this function only checks the resulting facts and names the first
 * reason rather than truncating.
 *
 * @experimental
 */
export function validateAnimatedFrameSchedule(
  schedule: AnimatedFrameSchedule,
): AnimatedScheduleResult {
  const durations = schedule.frameDurationsUs
  if (durations.length === 0) return { status: 'invalid', reason: 'empty' }
  if (schedule.frameCount !== durations.length) {
    return { status: 'invalid', reason: 'frame_count_mismatch' }
  }
  if (durations.length > ANIMATED_MAX_FRAMES) {
    return { status: 'invalid', reason: 'too_many_frames' }
  }
  let total = 0
  for (const duration of durations) {
    if (!Number.isFinite(duration) || duration <= 0) {
      return { status: 'invalid', reason: 'non_positive_duration' }
    }
    total += duration
  }
  const loop = Number.isFinite(schedule.loopDurationUs)
    ? schedule.loopDurationUs
    : total
  if (total <= 0) return { status: 'invalid', reason: 'non_positive_duration' }
  if (loop > ANIMATED_MAX_LOOP_US) return { status: 'invalid', reason: 'loop_too_long' }
  return {
    status: 'ready',
    schedule: { ...schedule, loopDurationUs: Math.round(loop) as Micros },
  }
}

/**
 * The frame visible at a local time, measured from the layer's own start.
 *
 * `t mod loop`, integer throughout. A time exactly on a boundary selects the
 * frame beginning there, and a negative time is clamped into the loop rather
 * than producing a negative index.
 *
 * @experimental
 */
export function animatedFrameAt(schedule: AnimatedFrameSchedule, localTimeUs: Micros): number {
  'worklet'
  const durations = schedule.frameDurationsUs
  const loop = schedule.loopDurationUs
  if (durations.length === 0 || !(loop > 0)) return 0
  let at = Math.round(localTimeUs) % loop
  if (at < 0) at += loop
  let cursor = 0
  for (let i = 0; i < durations.length; i += 1) {
    cursor += durations[i]!
    if (at < cursor) return i
  }
  return durations.length - 1
}

/** The stable resource id for one frame of one overlay. @experimental */
export function animatedFrameResourceId(overlayId: string, frameIndex: number): string {
  'worklet'
  return `${overlayId}#f${frameIndex}`
}

/**
 * Every local instant at which the visible frame changes, plus both ends.
 *
 * Used by the program compiler to cut segments at frame boundaries. Bounded by
 * the schedule's frame and loop limits; it never emits a boundary per output
 * frame.
 *
 * @experimental
 */
export function animatedFrameBoundaries(
  schedule: AnimatedFrameSchedule,
  startUs: Micros,
  endUs: Micros,
): Micros[] {
  const out: Micros[] = []
  if (!(endUs > startUs) || schedule.frameDurationsUs.length === 0) return out
  out.push(Math.max(0, Math.round(startUs)) as Micros)
  let local = 0
  let loopOffset = 0
  const loop = schedule.loopDurationUs
  while (startUs + loopOffset < endUs && loop > 0) {
    for (const duration of schedule.frameDurationsUs) {
      local += duration
      const boundary = startUs + loopOffset + local
      if (boundary > startUs && boundary < endUs) out.push(Math.round(boundary) as Micros)
    }
    loopOffset += loop
    local = 0
  }
  out.push(Math.round(endUs) as Micros)
  return [...new Set(out)].sort((a, b) => a - b)
}
