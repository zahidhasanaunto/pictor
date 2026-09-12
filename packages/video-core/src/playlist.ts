import { clipDuration, layout } from './timeline'
import { type Micros } from './time'
import { type MediaSource, type VideoClip, type VideoProject } from './types'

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
 * description of a playlist; `@pictor-sdk/video-android` turns that into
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

/**
 * A clip a player cannot open, and why.
 *
 * Returned rather than skipped. A skipped clip keeps its span on the timeline
 * while contributing nothing to playback, so the timeline's duration and the
 * player's silently disagree and every seam after it lands in the wrong place.
 * Making that visible is the whole point of this type.
 */
export interface UnsupportedSource {
  clipId: string
  kind: string
  /** Machine-readable, so a host can branch without parsing prose. */
  reason: 'photo-unsupported' | 'empty-window'
  message: string
}

/** What a project maps to: the playable windows, and what could not play. */
export interface PlaylistResult {
  items: PlaylistItem[]
  /**
   * Clips omitted from the playlist. **Non-empty means the timeline's duration
   * no longer matches what will play**, and a caller must say so rather than
   * proceed.
   */
  unsupported: UnsupportedSource[]
}

/** A position in a player's terms. */
export interface WindowPosition {
  windowIndex: number
  /** Offset from the item's clipping start, in microseconds. */
  positionUs: Micros
}

/**
 * The playable windows of a project, and everything that cannot play.
 *
 * Photos are **reported, not skipped**. Media3 1.9.4 can hold a still in a
 * playlist — `MediaItem.Builder.setImageDurationMs` gives it a real duration on
 * the player's own clock — but its `ImageRenderer` writes to an `ImageOutput`
 * callback as a `Bitmap` and has no `Surface` at all (`MSG_SET_IMAGE_OUTPUT` is
 * a different message from `MSG_SET_VIDEO_OUTPUT`). So a photo cannot reach the
 * persistent external-OES texture the compositor draws, and quietly dropping it
 * would leave the timeline claiming a duration the player will never produce.
 * See `docs/research/media3-photo-clips.md`.
 *
 * Clips whose trim leaves nothing are reported for the same reason: some
 * players treat a zero-length item as an immediate transition and others as an
 * error, and neither is what the timeline says.
 *
 * A window index is not a clip index. The clips after an unsupported one keep
 * their true `timelineStartUs`, so a caller that chooses to play the remainder
 * still gets correct seam positions for what it does play.
 */
/**
 * Whether a clip becomes a playable window.
 *
 * The single definition of the rule {@link playlistOf} enforces and
 * {@link clipIdForWindow} must agree with. Two copies of "which clips play"
 * put the window indices out of step with the playlist, and every seam after
 * the first divergence then resolves to the wrong clip — silently, because both
 * halves are individually self-consistent.
 */
export function isPlayableWindow(clip: VideoClip): boolean {
  'worklet'
  return clip.kind === 'video' && clip.sourceOut > clip.sourceIn
}

/**
 * Which clip a player window belongs to.
 *
 * A window index is a position among the **playable** clips, not among all of
 * them, so this cannot be `project.clips[windowIndex]`. Returns null for an
 * index no window has.
 *
 * Worklet-callable: it is the resolver the composition uses to check that a
 * decoded frame belongs to the clip the playhead selected, and that check has
 * to happen where the frame is, on the UI runtime.
 */
export function clipIdForWindow(
  project: VideoProject,
  windowIndex: number,
): string | null {
  'worklet'
  if (!Number.isInteger(windowIndex) || windowIndex < 0) return null
  let seen = 0
  for (let i = 0; i < project.clips.length; i += 1) {
    const clip = project.clips[i]!
    if (!isPlayableWindow(clip)) continue
    if (seen === windowIndex) return clip.id
    seen += 1
  }
  return null
}

export function playlistOf(project: VideoProject): PlaylistResult {
  const items: PlaylistItem[] = []
  const unsupported: UnsupportedSource[] = []
  for (const placement of layout(project)) {
    const { clip } = placement
    if (clip.kind !== 'video') {
      unsupported.push({
        clipId: clip.id,
        kind: clip.kind,
        reason: 'photo-unsupported',
        message:
          `clip ${clip.id} is a ${clip.kind}: Media3's ImageRenderer delivers a Bitmap to ` +
          'setImageOutput and never to the video Surface, so it cannot be composed through ' +
          'the persistent external texture. Remove it or wait for photo support.',
      })
      continue
    }
    if (!isPlayableWindow(clip)) {
      unsupported.push({
        clipId: clip.id,
        kind: clip.kind,
        reason: 'empty-window',
        message: `clip ${clip.id} has an empty trim window (${clip.sourceIn}..${clip.sourceOut})`,
      })
      continue
    }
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
  return { items, unsupported }
}

/**
 * How much of the timeline the player will actually produce.
 *
 * The **sum of the window spans**, not the last window's end. Those differ
 * exactly when something in the middle is unsupported, which is the case this
 * exists to catch: a photo between two videos leaves the final window ending
 * where the project ends, so an end-based measure reports no divergence at all
 * while three seconds of the timeline will never play.
 *
 * Compare against `projectDuration` to get the divergence, and refuse to
 * proceed when it is not zero.
 */
export function playableDuration(result: PlaylistResult): Micros {
  let total = 0
  for (const item of result.items) total += item.timelineEndUs - item.timelineStartUs
  return total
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
