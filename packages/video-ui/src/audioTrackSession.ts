import {
  audioPercentToGain,
  audioGainToPercent,
  clampAudioFades,
  clampAudioGain,
  commitAudioSpan,
  createAudioItem,
  moveAudioSpan,
  trimAudioEnd,
  trimAudioStart,
  type AudioItem,
  type AudioSpan,
  type VideoCommand,
} from '@pictor-sdk/video-core'

/**
 * Turning a settled audio gesture into exactly one command.
 *
 * ## Why one, and why it is not always the obvious one
 *
 * A move changes `start`, so it is `audio/move`. Trimming the **end** changes
 * `sourceOut`, so it is `audio/trim`. Trimming the **start** changes `start`
 * *and* `sourceIn` together — the audible content has to stay where it is — and
 * there is no command that carries both, so it is `audio/patch`.
 *
 * Reaching for `audio/move` followed by `audio/trim` would be the natural
 * mistake and it costs two Undo steps for one drag: a person would press Undo,
 * watch the sound jump halfway back, and press it again. Worse, the
 * intermediate state is one the document should never hold — the sound slid
 * without its window, which is audibly the wrong audio.
 *
 * ## Nothing here re-decides a bound
 *
 * Every clamp comes from `@pictor-sdk/video-core`, so a nudge action and a drag
 * cannot disagree about where a boundary is. This module chooses the command;
 * it does not choose the value.
 *
 * @experimental
 */

/** The span an item currently occupies. @experimental */
export function audioSpanOf(item: AudioItem): AudioSpan {
  return { start: item.start, sourceIn: item.sourceIn, sourceOut: item.sourceOut }
}

/**
 * One command for a settled retime, or `null` when nothing changed.
 *
 * `null` covers a drag that never moved, one that returned to its anchor, and
 * one that spent its whole length against a clamp.
 *
 * @experimental
 */
export function audioSpanCommand(
  id: string,
  anchor: AudioSpan,
  draft: AudioSpan,
): VideoCommand | null {
  const settled = commitAudioSpan({ anchor, draft })
  if (settled === null) return null

  const movedStart = settled.start !== anchor.start
  const movedIn = settled.sourceIn !== anchor.sourceIn
  const movedOut = settled.sourceOut !== anchor.sourceOut

  // A start trim: two fields at once, so the one command that carries both.
  if (movedStart && movedIn) {
    return {
      type: 'audio/patch',
      id,
      patch: { start: settled.start, sourceIn: settled.sourceIn, sourceOut: settled.sourceOut },
    }
  }
  if (movedStart) return { type: 'audio/move', id, start: settled.start }
  if (movedIn || movedOut) {
    return { type: 'audio/trim', id, sourceIn: settled.sourceIn, sourceOut: settled.sourceOut }
  }
  return null
}

/** What a drag was asking for, in the track's own terms. @experimental */
export type AudioDragKind = 'move' | 'trim-start' | 'trim-end'

/**
 * Where a drag lands, given the anchor it started from.
 *
 * The source's full length is needed for an end trim and nothing else — a sound
 * cannot be stretched past the end of its file — and it is passed in because
 * the span does not carry it.
 *
 * @experimental
 */
export function audioDragTo(
  anchor: AudioSpan,
  kind: AudioDragKind,
  deltaUs: number,
  sourceDurationUs: number,
): AudioSpan {
  if (kind === 'move') return moveAudioSpan(anchor, anchor.start + deltaUs)
  if (kind === 'trim-start') return trimAudioStart(anchor, anchor.start + deltaUs)
  const end = anchor.start + (anchor.sourceOut - anchor.sourceIn)
  return trimAudioEnd(anchor, end + deltaUs, sourceDurationUs as never)
}

/**
 * One command for a volume change, or `null` if it is the value already held.
 *
 * @experimental
 */
export function audioGainCommand(item: AudioItem, gain: number): VideoCommand | null {
  const next = clampAudioGain(gain)
  if (next === clampAudioGain(item.gain)) return null
  return { type: 'audio/patch', id: item.id, patch: { gain: next } }
}

/**
 * One command for a fade change, or `null` if nothing moved.
 *
 * Both fades are sent together even when only one was adjusted, because
 * clamping is a decision about the pair: lengthening the fade in can be what
 * shortens the fade out, and sending only the field the person touched would
 * leave the document holding a pair that overlaps.
 *
 * @experimental
 */
export function audioFadeCommand(
  item: AudioItem,
  fadeInUs: number,
  fadeOutUs: number,
): VideoCommand | null {
  const length = Math.max(0, item.sourceOut - item.sourceIn)
  const next = clampAudioFades(fadeInUs, fadeOutUs, length as never)
  const currentIn = item.fadeIn ?? 0
  const currentOut = item.fadeOut ?? 0
  if (next.fadeIn === currentIn && next.fadeOut === currentOut) return null
  return {
    type: 'audio/patch',
    id: item.id,
    patch: { fadeIn: next.fadeIn, fadeOut: next.fadeOut },
  }
}

/*
  There is deliberately no "repair the fades after a trim" command.

  A trim can leave a fade longer than the sound it belongs to, and the tempting
  fix is to follow the trim with a second command that shortens it. That breaks
  the rule this module exists to keep — one gesture, one Undo step — and it is
  not needed: `compileAudioMixProgram` already caps every ramp at what is
  audible, so nothing renders wrongly. The document holds a fade longer than its
  sound, and if the sound is lengthened again the fade the person chose is still
  there, which is the better of the two behaviours.
*/

/**
 * One command for an adjustment action, or `null` if it changes nothing.
 *
 * The same rules a drag goes through, reached a different way. Both paths end
 * in the functions above, so an action pressed at a boundary and a drag held
 * against one settle in the same place — and a person using the actions is
 * editing the same document, not a parallel one with its own limits.
 *
 * @experimental
 */
export function audioActionCommand(
  item: AudioItem,
  action: AudioBarAction,
  steps: { nudgeUs: number; volumePercent: number; fadeUs: number },
): VideoCommand | null {
  const anchor = audioSpanOf(item)
  const sourceDuration = item.metadata.duration ?? item.sourceOut
  const drag = (kind: AudioDragKind, delta: number) =>
    audioSpanCommand(item.id, anchor, audioDragTo(anchor, kind, delta, sourceDuration))

  switch (action) {
    case 'move-earlier':
      return drag('move', -steps.nudgeUs)
    case 'move-later':
      return drag('move', steps.nudgeUs)
    case 'start-earlier':
      return drag('trim-start', -steps.nudgeUs)
    case 'start-later':
      return drag('trim-start', steps.nudgeUs)
    case 'end-earlier':
      return drag('trim-end', -steps.nudgeUs)
    case 'end-later':
      return drag('trim-end', steps.nudgeUs)
    case 'volume-up':
    case 'volume-down': {
      // Stepped in whole percent so repeated presses land on round numbers
      // rather than drifting through floating point.
      const percent =
        audioGainToPercent(item.gain) +
        (action === 'volume-up' ? steps.volumePercent : -steps.volumePercent)
      return audioGainCommand(item, audioPercentToGain(percent))
    }
    case 'fade-in-longer':
      return audioFadeCommand(item, (item.fadeIn ?? 0) + steps.fadeUs, item.fadeOut ?? 0)
    case 'fade-in-shorter':
      return audioFadeCommand(item, (item.fadeIn ?? 0) - steps.fadeUs, item.fadeOut ?? 0)
    case 'fade-out-longer':
      return audioFadeCommand(item, item.fadeIn ?? 0, (item.fadeOut ?? 0) + steps.fadeUs)
    case 'fade-out-shorter':
      return audioFadeCommand(item, item.fadeIn ?? 0, (item.fadeOut ?? 0) - steps.fadeUs)
    case 'duplicate':
      return { type: 'audio/add', item: duplicateAudioItem(item) }
    case 'delete':
      return { type: 'audio/remove', id: item.id }
  }
}

/**
 * A copy of a sound, sharing its source.
 *
 * The same `source` object, deliberately: the bytes are already stored under
 * their content hash, and duplicating an item is not a reason to hold a second
 * copy of a song. Only the id is new — everything a person set, including
 * volume and both fades, comes along.
 *
 * @experimental
 */
export function duplicateAudioItem(item: AudioItem): AudioItem {
  return createAudioItem(item.kind, item.source, item.metadata, {
    start: item.start,
    sourceIn: item.sourceIn,
    sourceOut: item.sourceOut,
    gain: item.gain,
    ...(item.fadeIn === undefined ? {} : { fadeIn: item.fadeIn }),
    ...(item.fadeOut === undefined ? {} : { fadeOut: item.fadeOut }),
  })
}

/** The actions a bar offers. Mirrors `AudioBarAction` in the track. @experimental */
export type AudioBarAction =
  | 'move-earlier'
  | 'move-later'
  | 'start-earlier'
  | 'start-later'
  | 'end-earlier'
  | 'end-later'
  | 'volume-up'
  | 'volume-down'
  | 'fade-in-longer'
  | 'fade-in-shorter'
  | 'fade-out-longer'
  | 'fade-out-shorter'
  | 'duplicate'
  | 'delete'

/**
 * The fade durations a control cycles through.
 *
 * Presets rather than a continuous ramp, because a rail button is a poor
 * numeric input and these are the lengths anyone actually reaches for. Every
 * value is explicit and every value is reachable by pressing repeatedly.
 *
 * @experimental
 */
export const AUDIO_FADE_PRESETS_US: readonly number[] = [0, 250_000, 500_000, 1_000_000, 2_000_000]

/**
 * The next fade in the cycle, wrapping at the end.
 *
 * One control per side instead of a longer/shorter pair. The pair was tried
 * first and it put nine items in a rail that fits six, which pushed Duplicate
 * and Delete off the right-hand edge — reachable only by discovering that the
 * rail scrolls. Halving the fade controls is what brings the rail back inside
 * its own width.
 *
 * The finer longer/shorter steps remain as accessibility actions, where they
 * cost no space.
 *
 * @experimental
 */
export function audioFadeCycleCommand(
  item: AudioItem,
  side: 'in' | 'out',
  presets: readonly number[] = AUDIO_FADE_PRESETS_US,
): VideoCommand | null {
  const current = (side === 'in' ? item.fadeIn : item.fadeOut) ?? 0
  // The first preset strictly longer than the current value, else back to the
  // start. A value the presets do not contain — set by the finer actions —
  // therefore steps up to the next one rather than jumping to zero.
  const next = presets.find((p) => p > current) ?? presets[0] ?? 0
  return side === 'in'
    ? audioFadeCommand(item, next, item.fadeOut ?? 0)
    : audioFadeCommand(item, item.fadeIn ?? 0, next)
}
