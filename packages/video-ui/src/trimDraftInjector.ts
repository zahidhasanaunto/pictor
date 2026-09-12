import { MIN_CLIP_MICROS, type VideoClip } from '@pictor-sdk/video-core'
import { trimBounds } from './trimSession'
import { TIMELINE_DIAGNOSTICS } from './timelineCounters'
import type { TrimVisual, TrimVisualValue } from './trimVisual'

/**
 * Hold an exact trim draft, so its pixels can be photographed.
 *
 * ## Why this exists
 *
 * A mid-drag state could not be captured from the host. `input motionevent`
 * never reaches the gesture handler — its captures came back pixel-identical to
 * the un-dragged clip, which would have handed a refactor four copies of a still
 * frame to pass against. `input swipe` with a concurrent capture does reach it
 * and is not repeatable: two identical runs differed in every one of 270 000
 * pixels, because the instant of capture against an interpolated swipe is not
 * controllable from outside the device.
 *
 * So the reference is frozen for a **given draft** rather than a given finger.
 * That is the better claim anyway: what a rendering refactor owes is identical
 * pixels for identical draft inputs, and how a draft was produced is no part of
 * it.
 *
 * ## What it does not do
 *
 * Dispatch anything. It writes the shared value the gesture writes and nothing
 * else, so the project, the playhead, the selection and the history are
 * untouched — clearing restores the exact pre-draft pixels and leaves Undo
 * exactly as it was, because no command was ever issued.
 *
 * ## Refusals
 *
 * Every invalid input is refused rather than clamped. A clamp would silently
 * photograph a different draft from the one the manifest records, and a golden
 * reference that does not describe its own inputs is worse than none — the whole
 * point is that the pixels and the arithmetic snapshot describe the same state.
 *
 * Inert unless the build asked: see {@link TIMELINE_DIAGNOSTICS}.
 *
 * @experimental
 */

/** @experimental */
export interface TrimDraftInjection {
  clip: VideoClip
  index: number
  edge: 'start' | 'end'
  /** Already-clamped translation, as the gesture would have written it. */
  deltaPx: number
  pxPerSecond: number
}

/** Why an injection was refused. `null` when it was accepted. @experimental */
export type TrimDraftRefusal =
  | 'diagnostics are not enabled in this build'
  | 'the clip id is empty'
  | 'the index is not a whole number at or above zero'
  | 'the edge must be start or end'
  | 'the delta is not finite'
  | 'the scale must be a positive number'
  | 'the delta is outside the tested trim bounds'
  | null

/**
 * Write the draft, or say why not.
 *
 * The bounds are the model's own — `trimBounds`, which is what the gesture
 * clamps against — so a delta this accepts is one a finger could have produced,
 * and a delta it refuses is one no capture should be frozen for.
 *
 * @experimental
 */
export function injectTrimDraft(
  value: TrimVisualValue,
  injection: TrimDraftInjection,
): TrimDraftRefusal {
  if (!TIMELINE_DIAGNOSTICS) return 'diagnostics are not enabled in this build'
  const { clip, index, edge, deltaPx, pxPerSecond } = injection
  if (typeof clip?.id !== 'string' || clip.id.length === 0) return 'the clip id is empty'
  if (!Number.isInteger(index) || index < 0) {
    return 'the index is not a whole number at or above zero'
  }
  if (edge !== 'start' && edge !== 'end') return 'the edge must be start or end'
  if (!Number.isFinite(deltaPx)) return 'the delta is not finite'
  if (!Number.isFinite(pxPerSecond) || pxPerSecond <= 0) {
    return 'the scale must be a positive number'
  }

  const perPx = 1_000_000 / pxPerSecond
  const from = edge === 'start' ? clip.sourceIn : clip.sourceOut
  const point = from + Math.round(deltaPx * perPx)
  const bounds = trimBounds(clip, edge)
  /*
    Refused, not clamped.

    A clamp would photograph a different draft from the one the manifest
    records, and the entire value of this freeze is that the pixels and the
    arithmetic snapshot describe the same state. A caller wanting the clamp
    should ask for the clamped delta.
  */
  if (point < bounds.lo || point > bounds.hi) return 'the delta is outside the tested trim bounds'

  const sourceIn = edge === 'start' ? point : clip.sourceIn
  const sourceOut = edge === 'end' ? point : clip.sourceOut
  const draft: TrimVisual = {
    active: true,
    clipId: clip.id,
    index,
    edge,
    deltaPx,
    durationUs: Math.max(MIN_CLIP_MICROS, sourceOut - sourceIn),
    sourceInUs: sourceIn,
  }
  // The same shared value the gesture writes, and only it.
  value.value = draft
  return null
}

/**
 * Drop the draft.
 *
 * Restores the committed presentation exactly, because nothing was committed:
 * every consumer reads `active` first and falls back to the model.
 *
 * @experimental
 */
export function clearTrimDraft(value: TrimVisualValue): void {
  if (!TIMELINE_DIAGNOSTICS) return
  value.value = {
    active: false,
    clipId: '',
    index: -1,
    edge: 'start',
    deltaPx: 0,
    durationUs: 0,
    sourceInUs: 0,
  }
}
