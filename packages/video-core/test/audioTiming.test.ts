import { describe, expect, it } from 'vitest'
import {
  audioGainToPercent,
  audioPercentToGain,
  audioSpanLength,
  clampAudioFades,
  clampAudioGain,
  compileAudioMixProgram,
  createAudioItem,
  createVideoClip,
  createVideoProject,
  gainAt,
  moveAudioSpan,
  sameAudioSpan,
  trimAudioEnd,
  trimAudioStart,
  MIN_CLIP_MICROS,
  type AudioSpan,
  type Micros,
} from '../src'

/**
 * Editing a sound's placement, volume and fades.
 *
 * The rule underneath every case here: this module settles what values a
 * document may hold, and `compileAudioMixProgram` remains the only thing that
 * decides what those values *do*. Where a test needs to know what a fade sounds
 * like, it asks `gainAt` rather than recomputing a ramp.
 */

const S = 1_000_000
const span = (over: Partial<AudioSpan> = {}): AudioSpan => ({
  start: (10 * S) as Micros,
  sourceIn: (2 * S) as Micros,
  sourceOut: (8 * S) as Micros,
  ...over,
})

describe('moving a sound', () => {
  it('keeps its window, so the audio is the same audio', () => {
    const moved = moveAudioSpan(span(), 25 * S)
    expect(moved.start).toBe(25 * S)
    expect(moved.sourceIn).toBe(2 * S)
    expect(moved.sourceOut).toBe(8 * S)
    expect(audioSpanLength(moved)).toBe(6 * S)
  })

  it('keeps its length at the start of the project', () => {
    // A sound that shortened itself by being dragged to zero would be a retime
    // that silently edited content.
    const moved = moveAudioSpan(span(), -50 * S)
    expect(moved.start).toBe(0)
    expect(audioSpanLength(moved)).toBe(6 * S)
  })

  it('ignores a start that is not a number', () => {
    expect(sameAudioSpan(moveAudioSpan(span(), Number.NaN), span())).toBe(true)
  })
})

describe('trimming the start edge', () => {
  it('advances the source window by the same amount, so content stays put', () => {
    /*
      The whole distinction between a trim and a move. Advancing `start` alone
      slides the same audio later; advancing `sourceIn` alone leaves a gap where
      the sound used to begin.
    */
    const trimmed = trimAudioStart(span(), 12 * S)
    expect(trimmed.start).toBe(12 * S)
    expect(trimmed.sourceIn).toBe(4 * S)
    expect(trimmed.sourceOut).toBe(8 * S)
    expect(audioSpanLength(trimmed)).toBe(4 * S)
  })

  it('stops where the source runs out, not at the project start', () => {
    // Two seconds of source lie before the edge, so the earliest the edge can
    // reach is two seconds earlier — even though the project start is further.
    const trimmed = trimAudioStart(span(), 0)
    expect(trimmed.start).toBe(8 * S)
    expect(trimmed.sourceIn).toBe(0)
    expect(audioSpanLength(trimmed)).toBe(8 * S)
  })

  it('stops at the minimum length when dragged the other way', () => {
    const trimmed = trimAudioStart(span(), 99 * S)
    expect(audioSpanLength(trimmed)).toBe(MIN_CLIP_MICROS)
    expect(trimmed.sourceOut).toBe(8 * S)
  })

  it('never lets the edge go before zero', () => {
    const trimmed = trimAudioStart(span({ start: (1 * S) as Micros }), -10 * S)
    expect(trimmed.start).toBeGreaterThanOrEqual(0)
    expect(trimmed.sourceIn).toBeGreaterThanOrEqual(0)
  })
})

describe('trimming the end edge', () => {
  const SOURCE = (30 * S) as Micros

  it('lengthens into the source that is left', () => {
    const trimmed = trimAudioEnd(span(), 20 * S, SOURCE)
    expect(trimmed.start).toBe(10 * S)
    expect(trimmed.sourceIn).toBe(2 * S)
    expect(trimmed.sourceOut).toBe(12 * S)
  })

  it('stops at the end of the file', () => {
    // 28 s of source remain after `sourceIn`, so the edge can reach 38 s and no
    // further. A trim that stopped somewhere else would look like a missed drag.
    const trimmed = trimAudioEnd(span(), 999 * S, SOURCE)
    expect(trimmed.sourceOut).toBe(SOURCE)
    expect(trimmed.start + audioSpanLength(trimmed)).toBe(38 * S)
  })

  it('stops at the minimum length', () => {
    const trimmed = trimAudioEnd(span(), 0, SOURCE)
    expect(audioSpanLength(trimmed)).toBe(MIN_CLIP_MICROS)
    expect(trimmed.start).toBe(10 * S)
  })
})

describe('volume', () => {
  it('holds 0 to 1 and refuses anything else', () => {
    expect(clampAudioGain(0.5)).toBe(0.5)
    expect(clampAudioGain(-1)).toBe(0)
    expect(clampAudioGain(4)).toBe(1)
    // Unchanged, not silent: a broken number must not mute a project.
    expect(clampAudioGain(Number.NaN)).toBe(1)
  })

  it('round-trips through whole percentages', () => {
    for (const percent of [0, 1, 37, 50, 99, 100]) {
      expect(audioGainToPercent(audioPercentToGain(percent))).toBe(percent)
    }
    expect(audioPercentToGain(150)).toBe(1)
    expect(audioPercentToGain(-5)).toBe(0)
  })
})

describe('fades', () => {
  const LENGTH = (6 * S) as Micros

  it('holds what fits', () => {
    expect(clampAudioFades(1 * S, 2 * S, LENGTH)).toEqual({ fadeIn: 1 * S, fadeOut: 2 * S })
  })

  it('caps a single fade at the length of the sound', () => {
    expect(clampAudioFades(99 * S, 0, LENGTH).fadeIn).toBe(6 * S)
  })

  it('caps the pair together, and the longer one yields', () => {
    /*
      The rule that is easy to miss. Overlapping fades multiply, so a sound with
      a full-length fade in *and* out never reaches full volume — it is audible
      only as a dip. The mix renders that faithfully; it is simply not something
      a person meant to ask for.
    */
    const both = clampAudioFades(5 * S, 4 * S, LENGTH)
    expect(both.fadeIn + both.fadeOut).toBe(6 * S)
    expect(both).toEqual({ fadeIn: 2 * S, fadeOut: 4 * S })
  })

  it('leaves a moment at full volume, checked through the mix', () => {
    /*
      Asked of `gainAt` rather than recomputed here. This module decides what
      values are allowed; the mix decides what they sound like, and a second
      implementation of the ramp arithmetic is the drift that separation exists
      to prevent.
    */
    const clamped = clampAudioFades(5 * S, 4 * S, LENGTH)
    const project = {
      ...createVideoProject(),
      clips: [
        createVideoClip(
          'video',
          { kind: 'uri', uri: 'c' },
          { duration: (20 * S) as Micros, size: { width: 10, height: 10 } },
        ),
      ],
      audio: [
        createAudioItem(
          'music',
          { kind: 'uri', uri: 's' },
          { duration: (30 * S) as Micros, hasAudio: true },
          {
            id: 'song',
            start: 0 as Micros,
            sourceIn: 0 as Micros,
            sourceOut: LENGTH,
            fadeIn: clamped.fadeIn,
            fadeOut: clamped.fadeOut,
          },
        ),
      ],
    }
    const mix = compileAudioMixProgram(project)
    const song = mix.spans.find((s) => s.id === 'song')!
    // Where the fade in ends and the fade out has not begun.
    expect(gainAt(song, clamped.fadeIn as Micros)).toBeCloseTo(1, 5)
    // And the edges are still silent.
    expect(gainAt(song, 0 as Micros)).toBeCloseTo(0, 5)
  })

  it('treats broken numbers as no fade', () => {
    expect(clampAudioFades(Number.NaN, Number.POSITIVE_INFINITY, LENGTH)).toEqual({
      fadeIn: 0,
      fadeOut: 0,
    })
  })
})
