import type { SharedValue } from 'react-native-reanimated'

/**
 * The in-flight trim, as the UI runtime sees it.
 *
 * One shared value carries the whole drag, so the handle, the clip body and the
 * clips after it all move from the same number in the same frame. The
 * alternative — a value each — lets them disagree for a frame, which reads as
 * the clip and its handle briefly coming apart.
 *
 * Written only by the gesture worklet and read only by animated styles: no
 * `runOnJS`, no store, no React, for the whole of a drag.
 *
 * @experimental
 */
export interface TrimVisual {
  /** `false` when no trim is running, and then nothing else here matters. */
  active: boolean
  clipId: string
  /** Where the dragged clip sits, so later clips know to move with it. */
  index: number
  edge: 'start' | 'end'
  /** Translation already clamped to the source and minimum-length bounds. */
  deltaPx: number
  /** The live length, in microseconds, for the badge. */
  durationUs: number
}

/** @experimental */
export const IDLE_TRIM: TrimVisual = {
  active: false,
  clipId: '',
  index: -1,
  edge: 'end',
  deltaPx: 0,
  durationUs: 0,
}

/**
 * How much a clip's width changes under the current draft.
 *
 * Dragging the end handle right widens the clip by the translation; dragging
 * the start handle right narrows it by the same amount, because the clip's left
 * edge is pinned by whatever precedes it in a packed timeline.
 *
 * @experimental
 */
export function trimWidthDelta(trim: TrimVisual, clipId: string): number {
  'worklet'
  if (!trim.active || trim.clipId !== clipId) return 0
  return trim.edge === 'end' ? trim.deltaPx : -trim.deltaPx
}

/**
 * How far a clip slides because an earlier clip changed length.
 *
 * Only clips *after* the dragged one move, and they move by the same amount its
 * width changed — which is what keeps the timeline packed while the model is
 * still untouched.
 *
 * @experimental
 */
export function trimShift(trim: TrimVisual, index: number): number {
  'worklet'
  if (!trim.active || index <= trim.index) return 0
  return trim.edge === 'end' ? trim.deltaPx : -trim.deltaPx
}

/**
 * `formatMicros`, as a worklet.
 *
 * The badge updates on the UI runtime while a drag is in flight, and
 * `@pictor/video-core` is deliberately free of Reanimated, so its formatter
 * cannot be called from there — attempting it crashes the process with
 * "Object is not a function", which is how this twin came to exist.
 *
 * A second implementation of a format is a second thing to get wrong, so
 * `trimVisual.test.ts` checks it against the original across a grid rather than
 * trusting that they were written to match. **Changing either side means
 * changing both** — this twin is on the register in `README.md` under
 * "Duplicated boundary logic".
 *
 * @experimental
 */
export function formatMicrosWorklet(micros: number): string {
  'worklet'
  const sign = micros < 0 ? '-' : ''
  const total = Math.abs(micros)
  const minutes = Math.floor(total / 60_000_000)
  const seconds = Math.floor((total % 60_000_000) / 1_000_000)
  const millis = Math.floor((total % 1_000_000) / 1_000)
  const ss = seconds < 10 ? '0' + String(seconds) : String(seconds)
  const ms = millis < 10 ? '00' + String(millis) : millis < 100 ? '0' + String(millis) : String(millis)
  return sign + String(minutes) + ':' + ss + '.' + ms
}

/** @experimental */
export type TrimVisualValue = SharedValue<TrimVisual>
