import { describe, expect, it } from 'vitest'
import {
  audioActionCommand,
  audioDragTo,
  audioFadeCycleCommand,
  audioFadeCommand,
  audioGainCommand,
  audioSpanCommand,
  audioSpanOf,
} from '../src/audioTrackSession'
import {
  assignAudioLanes,
  audioGainToPercent,
  createAudioItem,
  createVideoProject,
  reduceVideo,
  type AudioItem,
  type Micros,
  type VideoProject,
} from '@pictor-sdk/video-core'

/**
 * One gesture, one command, one Undo step.
 *
 * The failure this guards against is not a wrong value — the clamps live in
 * `@pictor-sdk/video-core` and are tested there. It is a drag that dispatches
 * *twice*, so Undo takes two presses and the state in between is one the
 * document should never hold.
 */

const S = 1_000_000
const SOURCE = 30 * S

const item = (over: Partial<AudioItem> = {}): AudioItem =>
  createAudioItem(
    'music',
    { kind: 'uri', uri: 'song' },
    { duration: SOURCE as Micros, hasAudio: true },
    {
      id: 'song',
      start: (10 * S) as Micros,
      sourceIn: (2 * S) as Micros,
      sourceOut: (8 * S) as Micros,
      ...over,
    },
  )

/** Apply a command and read the item back, so the reducer has the last word. */
const applied = (command: unknown, from: AudioItem = item()): AudioItem => {
  const project: VideoProject = { ...createVideoProject(), audio: [from] }
  return reduceVideo(project, command as never).audio[0]!
}

describe('a settled retime becomes one command', () => {
  it('moves with audio/move, leaving the window alone', () => {
    const anchor = audioSpanOf(item())
    const command = audioSpanCommand('song', anchor, audioDragTo(anchor, 'move', 5 * S, SOURCE))
    expect(command).toMatchObject({ type: 'audio/move', id: 'song', start: 15 * S })
    const next = applied(command)
    expect(next.sourceIn).toBe(2 * S)
    expect(next.sourceOut).toBe(8 * S)
  })

  it('trims the end with audio/trim', () => {
    const anchor = audioSpanOf(item())
    const command = audioSpanCommand('song', anchor, audioDragTo(anchor, 'trim-end', 3 * S, SOURCE))
    expect(command).toMatchObject({ type: 'audio/trim', id: 'song' })
    const next = applied(command)
    expect(next.start).toBe(10 * S)
    expect(next.sourceOut).toBe(11 * S)
  })

  it('trims the start with a single patch carrying both fields', () => {
    /*
      The case worth a test of its own. A start trim moves `start` and
      `sourceIn` together, and there is no command that carries both — so the
      natural mistake is `audio/move` followed by `audio/trim`. That is two Undo
      steps for one drag, and the state in between is the sound slid without its
      window, which is audibly the wrong audio.
    */
    const anchor = audioSpanOf(item())
    const command = audioSpanCommand('song', anchor, audioDragTo(anchor, 'trim-start', 2 * S, SOURCE))
    expect(command).toMatchObject({ type: 'audio/patch', id: 'song' })
    const next = applied(command)
    expect(next.start).toBe(12 * S)
    expect(next.sourceIn).toBe(4 * S)
    expect(next.sourceOut).toBe(8 * S)
  })

  it('says nothing for a drag that changed nothing', () => {
    const anchor = audioSpanOf(item())
    // Never moved, returned to the anchor, and held against a clamp all the way.
    expect(audioSpanCommand('song', anchor, audioDragTo(anchor, 'move', 0, SOURCE))).toBeNull()
    expect(
      audioSpanCommand('song', anchor, audioDragTo(anchor, 'trim-start', -99 * S, SOURCE)),
    ).not.toBeNull()
    const atFloor = audioDragTo(anchor, 'trim-start', -99 * S, SOURCE)
    // A second drag already at the clamp has nothing left to say.
    expect(audioSpanCommand('song', atFloor, audioDragTo(atFloor, 'trim-start', -99 * S, SOURCE)))
      .toBeNull()
  })
})

describe('volume', () => {
  it('patches when it changes and stays quiet when it does not', () => {
    expect(audioGainCommand(item(), 0.4)).toMatchObject({
      type: 'audio/patch',
      patch: { gain: 0.4 },
    })
    expect(audioGainCommand(item({ gain: 0.4 }), 0.4)).toBeNull()
    // Clamped before comparison, so a value out of range that lands on the
    // current one is still a no-op rather than a history entry.
    expect(audioGainCommand(item({ gain: 1 }), 5)).toBeNull()
  })
})

describe('fades', () => {
  it('sends both fades together, because the clamp is about the pair', () => {
    /*
      Lengthening the fade in can be what shortens the fade out. Sending only
      the field the person touched would leave the document holding a pair that
      overlaps — two ramps multiplying, and a sound that never reaches full.
    */
    const command = audioFadeCommand(item(), 5 * S, 4 * S)
    expect(command).toMatchObject({ type: 'audio/patch' })
    const next = applied(command)
    expect((next.fadeIn ?? 0) + (next.fadeOut ?? 0)).toBe(6 * S)
  })

  it('stays quiet when the clamped pair is the pair already held', () => {
    const held = item({ fadeIn: (1 * S) as Micros, fadeOut: (1 * S) as Micros })
    expect(audioFadeCommand(held, 1 * S, 1 * S)).toBeNull()
    // Asking for more than fits, when what fits is what is already there.
    const full = item({ fadeIn: (6 * S) as Micros, fadeOut: 0 as Micros })
    expect(audioFadeCommand(full, 99 * S, 0)).toBeNull()
  })
})

describe('lanes on the audio track', () => {
  it('stacks overlapping sounds and shares a lane when they only touch', () => {
    const a = item({ id: 'a', start: 0 as Micros, sourceIn: 0 as Micros, sourceOut: (4 * S) as Micros })
    const b = item({ id: 'b', start: (2 * S) as Micros, sourceIn: 0 as Micros, sourceOut: (4 * S) as Micros })
    const c = item({ id: 'c', start: (4 * S) as Micros, sourceIn: 0 as Micros, sourceOut: (2 * S) as Micros })
    const lanes = assignAudioLanes([a, b, c])
    const laneOf = (id: string) => lanes.find((l) => l.overlayId === id)!.lane
    expect(laneOf('a')).toBe(0)
    expect(laneOf('b')).toBe(1)
    // Half-open: `c` starts exactly where `a` ended, so lane 0 is free again.
    expect(laneOf('c')).toBe(0)
  })

  it('measures a sound by its window, not by its source', () => {
    const lanes = assignAudioLanes([item()])
    expect(lanes[0]!.startUs).toBe(10 * S)
    expect(lanes[0]!.endUs).toBe(16 * S)
  })
})

describe('adjustment actions reach the same rules as a drag', () => {
  const STEPS = { nudgeUs: 100_000, volumePercent: 5, fadeUs: 250_000 }

  it('nudges timing through the same clamps', () => {
    const command = audioActionCommand(item(), 'move-later', STEPS)
    expect(applied(command).start).toBe(10 * S + 100_000)
  })

  it('settles where a drag settles, at a boundary', () => {
    /*
      The property that makes two paths safe. An action pressed against a
      boundary and a drag held against one must agree — otherwise a person who
      uses the actions is editing a document with different limits.
    */
    const atStart = item({ start: 0 as Micros, sourceIn: 0 as Micros })
    expect(audioActionCommand(atStart, 'move-earlier', STEPS)).toBeNull()
    expect(audioActionCommand(atStart, 'start-earlier', STEPS)).toBeNull()
  })

  it('steps volume in whole percent', () => {
    // Repeated presses must land on round numbers rather than drifting through
    // floating point.
    let current = item({ gain: 1 })
    for (let i = 0; i < 3; i += 1) {
      current = applied(audioActionCommand(current, 'volume-down', STEPS), current)
    }
    expect(audioGainToPercent(current.gain)).toBe(85)
  })

  it('lengthens and shortens each fade independently', () => {
    const longer = applied(audioActionCommand(item(), 'fade-in-longer', STEPS))
    expect(longer.fadeIn).toBe(250_000)
    expect(longer.fadeOut ?? 0).toBe(0)
    // Already at zero: nothing to shorten, and nothing to say.
    expect(audioActionCommand(item(), 'fade-out-shorter', STEPS)).toBeNull()
  })

  it('duplicates by sharing the source, not by copying the file', () => {
    const original = item({ gain: 0.4, fadeIn: (1 * S) as Micros })
    const command = audioActionCommand(original, 'duplicate', STEPS)
    expect(command).toMatchObject({ type: 'audio/add' })
    const copy = (command as { item: AudioItem }).item
    // A new identity, the same bytes, and everything the person set.
    expect(copy.id).not.toBe(original.id)
    expect(copy.source).toEqual(original.source)
    expect(copy.gain).toBe(0.4)
    expect(copy.fadeIn).toBe(1 * S)
    expect(copy.start).toBe(original.start)
  })

  it('deletes by id', () => {
    expect(audioActionCommand(item(), 'delete', STEPS)).toEqual({
      type: 'audio/remove',
      id: 'song',
    })
  })
})

describe('cycling a fade through presets', () => {
  it('steps up and wraps at the end', () => {
    let current = item({ fadeIn: 0 as Micros })
    const seen: number[] = []
    for (let i = 0; i < 6; i += 1) {
      const command = audioFadeCycleCommand(current, 'in')
      if (command === null) break
      current = applied(command, current)
      seen.push(current.fadeIn ?? 0)
    }
    expect(seen).toEqual([250_000, 500_000, 1_000_000, 2_000_000, 0, 250_000])
  })

  it('steps up from a value the presets do not contain', () => {
    // The finer accessibility actions can leave a fade between presets. It
    // should advance to the next one rather than jumping back to zero.
    const odd = item({ fadeIn: 750_000 as Micros })
    const next = applied(audioFadeCycleCommand(odd, 'in'), odd)
    expect(next.fadeIn).toBe(1_000_000)
  })

  it('leaves the other side alone', () => {
    const both = item({ fadeIn: 0 as Micros, fadeOut: (500_000) as Micros })
    const next = applied(audioFadeCycleCommand(both, 'in'), both)
    expect(next.fadeOut).toBe(500_000)
  })

  it('is still clamped to the sound, so a preset that does not fit is refused', () => {
    /*
      A six-second sound cannot take a two-second fade in *and* keep a
      four-second fade out — `clampAudioFades` decides that, not this function,
      which is the whole point of routing through it.
    */
    const tight = item({ fadeIn: (1_000_000) as Micros, fadeOut: (5_000_000) as Micros })
    const next = applied(audioFadeCycleCommand(tight, 'in'), tight)
    expect((next.fadeIn ?? 0) + (next.fadeOut ?? 0)).toBeLessThanOrEqual(6_000_000)
  })
})
