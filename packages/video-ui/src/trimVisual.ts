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
  /**
   * The draft in-point, in **source** time.
   *
   * Carried alongside the pixels because the filmstrip is positioned in source
   * time, not screen time: the frame the viewer should see at the moving edge is
   * a fact about the source, and deriving it again from `deltaPx` in the
   * renderer would be the second time-to-pixel expression this file exists to
   * avoid.
   */
  sourceInUs: number
}

/** @experimental */
export const IDLE_TRIM: TrimVisual = {
  active: false,
  clipId: '',
  index: -1,
  edge: 'end',
  deltaPx: 0,
  durationUs: 0,
  sourceInUs: 0,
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
 * How far a clip's body slides under a draft.
 *
 * Two different reasons, which is why one function answers for both.
 *
 * **The dragged clip itself** slides only on a start-edge drag, by the delta, so
 * its left edge stays under the finger. Paired with the negative width delta
 * above, its right edge lands exactly where it was — the opposite edge is
 * visually fixed, which is what makes the drag legible. Shrinking the body from
 * its right instead would leave the handle the finger is holding behind, which
 * is the defect this replaces.
 *
 * **Later clips** slide only on an end-edge drag, to keep the timeline packed
 * behind a right edge that is moving. On a start-edge drag the dragged clip's
 * right edge does not move, so nothing after it may move either; shifting them
 * would open or close a gap that the committed layout will not have.
 *
 * Earlier clips never move under either.
 *
 * @experimental
 */
export function trimShift(trim: TrimVisual, index: number): number {
  'worklet'
  if (!trim.active) return 0
  if (index === trim.index) return trim.edge === 'start' ? trim.deltaPx : 0
  if (index < trim.index) return 0
  return trim.edge === 'end' ? trim.deltaPx : 0
}

/**
 * How far one trim handle moves under a draft.
 *
 * The handle being dragged follows the finger; the other stays put, because it
 * marks an edge that is not moving. A handle belonging to some other clip does
 * not exist — handles are drawn only for the selection — but the index is taken
 * anyway so this cannot silently answer for the wrong clip.
 *
 * @experimental
 */
export function trimHandleShift(
  trim: TrimVisual,
  clipId: string,
  index: number,
  edge: 'start' | 'end',
): number {
  'worklet'
  if (!trim.active || trim.clipId !== clipId) return trimShift(trim, index)
  return trim.edge === edge ? trim.deltaPx : 0
}

/**
 * Stacking levels, as data rather than as render order alone.
 *
 * A selected clip and its chrome must paint over every unselected clip, and the
 * handles reach past their own clip's edges by design — so on Android a handle
 * cannot be lifted out of a lower sibling's stacking context by its own
 * `zIndex`. The whole selected clip is raised as one sibling instead, and the
 * playhead sits above that so it is never buried by the thing it measures.
 *
 * @experimental
 */
export const SELECTED_Z = 2

/** @experimental */
export const PLAYHEAD_Z = 3

/**
 * Render order that puts the selection last.
 *
 * Order, not just `zIndex`: a later sibling paints above an earlier one on every
 * platform, and the raised level then only has to win against the siblings it
 * already follows. Unselected clips keep their timeline order underneath.
 *
 * @experimental
 */
export function paintOrder<T>(items: readonly T[], isSelected: (item: T) => boolean): T[] {
  const back: T[] = []
  const front: T[] = []
  for (const item of items) (isSelected(item) ? front : back).push(item)
  return [...back, ...front]
}

/**
 * `formatMicros`, as a worklet.
 *
 * The badge updates on the UI runtime while a drag is in flight, and
 * `@pictor-sdk/video-core` is deliberately free of Reanimated, so its formatter
 * cannot be called from there — attempting it crashes the process with
 * "Object is not a function", which is how this twin came to exist.
 *
 * A second implementation of a format is a second thing to get wrong, so
 * `trimVisual.test.ts` checks it against the original across a grid rather than
 * trusting that they were written to match. **Changing either side means
 * changing both** — this twin is on the register in `docs/MILESTONES.md` under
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

/**
 * What the duration badge must read, drafted or committed.
 *
 * ## Why this exists as a function
 *
 * Because the branch that mattered was the one nobody wrote. The badge was
 *
 * ```ts
 * if (!active || clipId !== mine) return {}
 * return { text: formatMicrosWorklet(trim.value.durationUs) }
 * ```
 *
 * and an empty props object does not mean "revert" — it means "update nothing".
 * So a `TextInput` whose text had been driven to a drafted length kept that
 * length after the draft was cleared. Measured on a Pixel 7: the clamped
 * minimum draft put `0:00.001` on the badge, clearing the draft left it there,
 * and the geometry the presentation was handed said `0:10.000` the whole time.
 * Correct numbers, stale view — the one failure a comparison of the numbers
 * alone can never catch.
 *
 * Returning the committed text instead of nothing is the whole fix. Both
 * branches format through {@link formatMicrosWorklet}, so a drafted length and
 * a committed one can never disagree about how a duration is spelled, and the
 * committed value is passed in per evaluation rather than captured once — the
 * worklet re-runs when it changes, which is what makes a commit, an undo and a
 * selection change all land.
 *
 * @experimental
 */
export function badgeText(
  trim: TrimVisual | null,
  clipId: string,
  committedUs: number,
): string {
  'worklet'
  const drafting = trim !== null && trim.active && trim.clipId === clipId
  return formatMicrosWorklet(drafting ? trim.durationUs : committedUs)
}

/** @experimental */
export type TrimVisualValue = SharedValue<TrimVisual>
