import { MICROS_PER_SECOND } from '@pictor-sdk/video-core'
import type { OverlayLane } from '@pictor-sdk/video-core'

/**
 * Where a text bar sits on the track.
 *
 * ## Pixels from timeline zero, not from the viewport
 *
 * Every bar is positioned in the track's own content space, and the track is
 * slid as a whole by one parent transform. That is the same arrangement the
 * clip track uses, and it is what keeps scrolling and zooming free: moving the
 * playhead re-runs one `useAnimatedStyle` on the parent, not one per bar.
 *
 * The alternative — each bar computing its own viewport position from the live
 * playhead — needs an animated hook per overlay, which is the shape the O(1)
 * refactor removed from the clip track. It is not being reintroduced here.
 *
 * @experimental
 */

/** @experimental */
export interface TextBarRect {
  overlayId: string
  /** Pixels from timeline zero. */
  x: number
  width: number
  /** Row, 0 nearest the clip track. */
  lane: number
  startUs: number
  /** Exclusive. */
  endUs: number
}

/**
 * The smallest a bar may be drawn.
 *
 * A minimum-span overlay is a millisecond long and would be a fraction of a
 * pixel at any sane zoom — invisible, and impossible to tap. The bar is widened
 * to stay findable; the **document is untouched**, and the drawn width is never
 * read back as a duration.
 */
export const MIN_BAR_WIDTH = 12

/** @experimental */
export function textBarRect(lane: OverlayLane, pxPerSecond: number): TextBarRect {
  const x = (lane.startUs * pxPerSecond) / MICROS_PER_SECOND
  const end = (lane.endUs * pxPerSecond) / MICROS_PER_SECOND
  return {
    overlayId: lane.overlayId,
    x,
    width: Math.max(MIN_BAR_WIDTH, end - x),
    lane: lane.lane,
    startUs: lane.startUs,
    endUs: lane.endUs,
  }
}

/** Every bar, in timeline order. @experimental */
export function textBarRects(
  lanes: readonly OverlayLane[],
  pxPerSecond: number,
): TextBarRect[] {
  const out: TextBarRect[] = []
  for (let i = 0; i < lanes.length; i += 1) out.push(textBarRect(lanes[i]!, pxPerSecond))
  return out
}

/**
 * A drag in pixels, as a time delta.
 *
 * Worklet-safe and written out rather than calling `pxToUs`, for the reason
 * `trackTranslateX` gives: a `'worklet'` function from another package is not
 * linked at the call site.
 *
 * @experimental
 */
export function dragToMicros(dx: number, pxPerSecond: number): number {
  'worklet'
  if (!(pxPerSecond > 0) || !Number.isFinite(dx)) return 0
  return Math.round((dx / pxPerSecond) * MICROS_PER_SECOND)
}

/**
 * How much a bar should be shifted and stretched by a live retime.
 *
 * Returned as pixels so the dragged bar's one animated style is a pure
 * transform, with no layout pass while a finger is down.
 *
 * @experimental
 */
export function barDraftShift(
  anchor: { start: number; duration: number },
  draft: { start: number; duration: number },
  pxPerSecond: number,
): { translateX: number; widthDelta: number } {
  'worklet'
  const perUs = pxPerSecond / MICROS_PER_SECOND
  return {
    translateX: (draft.start - anchor.start) * perUs,
    widthDelta: (draft.duration - anchor.duration) * perUs,
  }
}
