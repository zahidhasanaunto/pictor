import { MIN_CLIP_MICROS } from './timeline'
import { MAX_TIMELINE_MICROS, type Micros } from './time'

/**
 * Retiming an overlay: move, trim start, trim end.
 *
 * ## The rules are the existing ones
 *
 * `overlay/move` accepts a start in `[0, MAX_TIMELINE_MICROS]`; `overlay/trim`
 * clamps duration to at least `MIN_CLIP_MICROS`. Nothing new is invented here —
 * this computes what those commands would settle on so a gesture can decide,
 * **before dispatching**, whether it is asking for a change at all.
 *
 * That order matters. `overlay/trim` returns the same project reference for a
 * no-op, so a clamped drag against a boundary already makes no history entry.
 * But a gesture that dispatched anyway would still push a command through the
 * reducer sixty times a second, and "the reducer will ignore it" is a weaker
 * guarantee than not saying it.
 *
 * ## Moving preserves duration
 *
 * Including at both boundaries. A move clamped at zero keeps its length and
 * starts at zero; it does not become shorter because it ran out of room. An
 * overlay that shortened itself by being dragged to the start of the project
 * would be a retime that silently edited content.
 *
 * @experimental
 */

/** A span, as the document stores it. @experimental */
export interface OverlaySpan {
  start: Micros
  duration: Micros
}

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v)

/**
 * Where a move lands, with its duration intact.
 *
 * @experimental
 */
export function moveOverlaySpan(span: OverlaySpan, toStartUs: number): OverlaySpan {
  'worklet'
  if (!Number.isFinite(toStartUs)) return span
  const duration = span.duration
  // The latest start that still leaves room for the whole span. A move never
  // trades length for position.
  const latest = Math.max(0, MAX_TIMELINE_MICROS - duration)
  return { start: Math.round(clamp(toStartUs, 0, latest)) as Micros, duration }
}

/**
 * Trimming the start edge: the end stays put.
 *
 * Dragging the start later shortens the overlay; dragging it earlier lengthens
 * it. The floor is the minimum span measured back from the fixed end, which is
 * why this cannot be expressed as "clamp the start to 0" — at the right-hand
 * limit the binding constraint is the minimum duration, not the project start.
 *
 * @experimental
 */
export function trimOverlayStart(span: OverlaySpan, toStartUs: number): OverlaySpan {
  'worklet'
  if (!Number.isFinite(toStartUs)) return span
  const end = span.start + span.duration
  // Never past the point that would leave less than the minimum span.
  const latest = end - MIN_CLIP_MICROS
  const start = Math.round(clamp(toStartUs, 0, Math.max(0, latest)))
  return { start: start as Micros, duration: Math.max(MIN_CLIP_MICROS, end - start) as Micros }
}

/**
 * Trimming the end edge: the start stays put.
 *
 * @experimental
 */
export function trimOverlayEnd(span: OverlaySpan, toEndUs: number): OverlaySpan {
  'worklet'
  if (!Number.isFinite(toEndUs)) return span
  const start = span.start
  const earliest = start + MIN_CLIP_MICROS
  const end = Math.round(clamp(toEndUs, earliest, MAX_TIMELINE_MICROS))
  return { start, duration: (end - start) as Micros }
}

/** Do two spans describe the same timing? @experimental */
export function sameSpan(a: OverlaySpan, b: OverlaySpan): boolean {
  'worklet'
  return a.start === b.start && a.duration === b.duration
}

/**
 * What a released retime gesture should dispatch, or `null` for nothing.
 *
 * `null` covers three cases that must all be silent: a cancelled gesture, a
 * drag returned to where it started, and a drag held against a clamp that was
 * already in force when it began. The third is the one worth naming — dragging
 * an overlay further left when it already starts at zero produces a stream of
 * identical clamped values, and every one of them is a no-op.
 *
 * @experimental
 */
export function commitOverlaySpan(options: {
  anchor: OverlaySpan
  draft: OverlaySpan
  cancelled?: boolean
}): OverlaySpan | null {
  'worklet'
  if (options.cancelled === true) return null
  const draft = options.draft
  if (!Number.isFinite(draft.start) || !Number.isFinite(draft.duration)) return null
  if (draft.duration < MIN_CLIP_MICROS) return null
  if (sameSpan(draft, options.anchor)) return null
  return draft
}
