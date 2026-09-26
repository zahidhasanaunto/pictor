import type { Micros } from '@pictor-sdk/video-core'

/**
 * What the native composition returns for one pull.
 *
 * There is deliberately no frame timestamp. `copyPixelBufferForItemTime:`'s
 * `itemTimeForDisplay` out parameter looked like one and is not — it echoes the
 * requested item time, so a filter comparing it against the requested position
 * compares a number to itself and lets a pre-seek picture through. A
 * `CVPixelBuffer` carries no presentation time, so the honest signals are
 * whether the buffer is *new* and whether the seek that asked for it has
 * finished.
 *
 * @experimental
 */
export interface PulledFrame {
  /** A pointer for Skia's native-buffer image factory, or 0 when none is ready. */
  buffer: number
  /** Where the transport is — what was asked for, not what is on screen. */
  clockUs: Micros
  /** Bumped by every seek and by closing. */
  generation: number
  /** The output had a *new* buffer for this instant, not the last one again. */
  fresh: boolean
  /** A seek is in flight; nothing pulled while this is true has landed. */
  seeking: boolean
  /** Handed-out buffers not yet given back. */
  outstanding: number
  ended: boolean
}

/** One clip's place in a composition, as `video-core` compiled it. *
 * @experimental
 */
export interface CompositionClip {
  uri: string
  sourceInUs: Micros
  sourceOutUs: Micros
  /** 1 is unchanged. Applied by scaling the inserted range. */
  speed: number
  /** Leave this clip's own sound out. Its span still occupies silence. */
  muted?: boolean
}

/**
 * Where a composition time falls, given the clips that built it.
 *
 * The composition is laid out in order, each clip contributing
 * `(sourceOut − sourceIn) / speed` of timeline. Pictor already knows that
 * arithmetic — this is the same walk, kept here so a test can ask "which clip
 * should be on screen at 3.2 s" without a device.
 *
 * Returns the clip index and how far into that clip's *source* the time falls,
 * or `null` past the end.
 *
 * @experimental
 */
export function clipAt(
  clips: readonly CompositionClip[],
  timeUs: Micros,
): { index: number; sourceUs: Micros } | null {
  let start = 0
  for (let i = 0; i < clips.length; i += 1) {
    const clip = clips[i]!
    const speed = clip.speed > 0 ? clip.speed : 1
    const span = (clip.sourceOutUs - clip.sourceInUs) / speed
    if (timeUs < start + span) {
      const into = (timeUs - start) * speed
      return { index: i, sourceUs: clip.sourceInUs + into }
    }
    start += span
  }
  return null
}

/** The composition's total length, from the same walk. *
 * @experimental
 */
export function compositionDurationUs(
  clips: readonly CompositionClip[],
): Micros {
  let total = 0
  for (const clip of clips) {
    const speed = clip.speed > 0 ? clip.speed : 1
    total += (clip.sourceOutUs - clip.sourceInUs) / speed
  }
  return Math.round(total)
}
