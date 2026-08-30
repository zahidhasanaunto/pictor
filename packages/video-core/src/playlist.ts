import { clipDuration, layout } from './timeline'
import { type Micros } from './time'
import { type MediaSource, type VideoProject } from './types'

/**
 * The project as a player's playlist, and the arithmetic between the two clocks.
 *
 * A multi-clip timeline and a player playlist are the same sequence counted two
 * different ways. The timeline counts one continuous run of microseconds from
 * zero; the player counts a window index plus an offset inside that window, and
 * its offsets are relative to each item's *clipping start* rather than to the
 * source. Getting the conversion slightly wrong does not fail loudly — it
 * produces a seam that lands a few frames off, or a seek that misses, and both
 * read as "the player is a bit imprecise".
 *
 * So the conversion lives here, in one pure pair of functions with a round-trip
 * test, rather than being written twice in Kotlin and TypeScript.
 *
 * Nothing in this file knows what a player is. It maps a project to a
 * description of a playlist; `@pictor/video-android` turns that into
 * `MediaItem`s.
 *
 * @experimental
 */

/**
 * One playable entry: a source, the window taken from it, and where that
 * window sits on the project timeline.
 *
 * Both spans are carried because they are genuinely different numbers whenever
 * speed is not 1, and because a skipped clip makes window order and timeline
 * order diverge. Deriving one from the other at the call site is where seams go
 * wrong.
 */
export interface PlaylistItem {
  /** The clip this came from, so a player event can be mapped back. */
  clipId: string
  source: MediaSource
  /** Clipping bounds in **source** time. */
  startUs: Micros
  endUs: Micros
  /** Playback rate for this window. Applied per item, not globally. */
  speed: number
  muted: boolean
  /** Where the window sits on the **project** timeline. */
  timelineStartUs: Micros
  timelineEndUs: Micros
}

/** A position in a player's terms. */
export interface WindowPosition {
  windowIndex: number
  /** Offset from the item's clipping start, in microseconds. */
  positionUs: Micros
}

/**
 * The playable windows of a project, in order.
 *
 * Photos are skipped: a still has no source a player can open, and it is drawn
 * by the compositor instead. Their timeline span is still respected, so the
 * clips after a photo keep their true `timelineStartUs` — a window index is not
 * a clip index and this is the file that knows it.
 *
 * Clips whose trim leaves nothing are dropped rather than queued as zero-length
 * items, which some players treat as an immediate transition and others as an
 * error.
 */
export function playlistOf(project: VideoProject): PlaylistItem[] {
  const items: PlaylistItem[] = []
  for (const placement of layout(project)) {
    const { clip } = placement
    if (clip.kind !== 'video') continue
    if (clip.sourceOut <= clip.sourceIn) continue
    items.push({
      clipId: clip.id,
      source: clip.source,
      startUs: clip.sourceIn,
      endUs: clip.sourceOut,
      speed: speedOf(clip.speed),
      muted: clip.muted === true,
      timelineStartUs: placement.start,
      timelineEndUs: placement.start + clipDuration(clip),
    })
  }
  return items
}

function speedOf(speed: number): number {
  return Number.isFinite(speed) && speed > 0 ? speed : 1
}

/**
 * Project time → the window to play and where in it.
 *
 * Half-open `[start, end)`, matching `clipAt`: a seam belongs to the clip that
 * begins there. A time past the end clamps to the last window's final instant
 * rather than returning null, because a player asked to seek beyond the end
 * should land on the last frame, not refuse.
 */
export function projectTimeToWindow(
  items: readonly PlaylistItem[],
  timeUs: Micros,
): WindowPosition | null {
  if (items.length === 0) return null
  const last = items[items.length - 1]!
  if (timeUs >= last.timelineEndUs) {
    return { windowIndex: items.length - 1, positionUs: last.endUs - last.startUs }
  }
  for (let index = 0; index < items.length; index++) {
    const item = items[index]!
    if (timeUs < item.timelineStartUs) {
      // Before this window and after the previous one's end: the gap a skipped
      // photo leaves. The honest answer is the start of the next playable
      // window, since that is what a player would show.
      return { windowIndex: index, positionUs: 0 }
    }
    if (timeUs < item.timelineEndUs) {
      const offset = timeUs - item.timelineStartUs
      return { windowIndex: index, positionUs: Math.round(offset * item.speed) }
    }
  }
  return { windowIndex: items.length - 1, positionUs: last.endUs - last.startUs }
}

/**
 * The inverse: a player's position → project time.
 *
 * Tested as a genuine inverse rather than by inspection, including through
 * speed, because a rounding difference between the two directions shows up as
 * a playhead that creeps away from the picture over a long timeline.
 */
export function windowToProjectTime(
  items: readonly PlaylistItem[],
  windowIndex: number,
  positionUs: Micros,
): Micros | null {
  const item = items[windowIndex]
  if (!item) return null
  const clamped = Math.max(0, Math.min(positionUs, item.endUs - item.startUs))
  return item.timelineStartUs + Math.round(clamped / item.speed)
}
