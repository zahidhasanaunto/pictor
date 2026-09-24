import type { Micros } from '@pictor-sdk/video-core'

/**
 * What the native composition returns for one pull.
 *
 * The two times are deliberately separate. `frameTimeUs` is the **output
 * frame's own presentation time** — where the picture on screen sits on the
 * composition timeline, which is the timeline Pictor laid the clips out on, so
 * it maps straight onto project time. `clockUs` is what the player was asked
 * for. They are different numbers: the clock keeps moving while the output is
 * still answering with the last decoded frame, and during a seek it is the
 * requested position rather than the one being shown.
 *
 * Reporting only the clock — which the first version of this did — means a
 * caller can never tell "the seek landed" from "the seek was requested".
 */
export interface PulledFrame {
  /** A pointer for Skia's native-buffer image factory, or 0 when none is ready. */
  buffer: number
  /** The displayed frame's position on the composition timeline, or -1. */
  frameTimeUs: Micros
  /** What the transport was asked for. Not the same thing. */
  clockUs: Micros
  /** Bumped by every seek and by closing. */
  generation: number
  /** Handed-out buffers not yet given back. */
  outstanding: number
  ended: boolean
}

/** One clip's place in a composition, as `video-core` compiled it. */
export interface CompositionClip {
  uri: string
  sourceInUs: Micros
  sourceOutUs: Micros
  /** 1 is unchanged. Applied by scaling the inserted range. */
  speed: number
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

/** The composition's total length, from the same walk. */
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
