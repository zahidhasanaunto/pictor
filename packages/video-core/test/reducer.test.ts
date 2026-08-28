import { describe, expect, it } from 'vitest'
import {
  clipDuration,
  layout,
  reduceVideo,
  sequenceDuration,
  MIN_CLIP_MICROS,
  type VideoCommand,
} from '../src'
import { audio, clip, overlay, project, SEC } from './helpers'

const base = () => project({ clips: [clip('a', 4), clip('b', 6)] })
const ids = (p: ReturnType<typeof base>) => p.clips.map((c) => c.id)

/** Every command that addresses something by id, with an id that is not there. */
const UNKNOWN_ID_COMMANDS: VideoCommand[] = [
  { type: 'clip/remove', id: 'nope' },
  { type: 'clip/reorder', id: 'nope', to: 0 },
  { type: 'clip/replace', id: 'nope', source: 'x', metadata: {} },
  { type: 'clip/trim', id: 'nope', sourceIn: 0 },
  { type: 'clip/split', id: 'nope', at: 1 * SEC },
  { type: 'clip/patch', id: 'nope', patch: { opacity: 0.5 } },
  { type: 'overlay/remove', id: 'nope' },
  { type: 'overlay/move', id: 'nope', start: 0 },
  { type: 'overlay/trim', id: 'nope', duration: SEC },
  { type: 'overlay/patch', id: 'nope', patch: { opacity: 0.5 } },
  { type: 'audio/remove', id: 'nope' },
  { type: 'audio/move', id: 'nope', start: 0 },
  { type: 'audio/trim', id: 'nope', sourceIn: 0 },
  { type: 'audio/patch', id: 'nope', patch: { gain: 0.5 } },
]

describe('the reducer is total', () => {
  it.each(UNKNOWN_ID_COMMANDS.map((c) => [c.type, c] as const))(
    '%s with an unknown id is a no-op that returns the same reference',
    (_label, command) => {
      // Reference identity, not deep equality: history decides whether anything
      // happened by comparing references, so a no-op must not allocate.
      const before = base()
      expect(reduceVideo(before, command)).toBe(before)
    },
  )

  it('never throws on a malformed time', () => {
    const before = base()
    for (const bad of [Number.NaN, Infinity, 1.5, -1]) {
      expect(() => reduceVideo(before, { type: 'overlay/move', id: 'x', start: bad })).not.toThrow()
      expect(() => reduceVideo(before, { type: 'clip/split', id: 'a', at: bad })).not.toThrow()
    }
  })
})

describe('clips', () => {
  it('adds at the end by default and at an index when asked', () => {
    expect(ids(reduceVideo(base(), { type: 'clip/add', clip: clip('c', 2) }))).toEqual(['a', 'b', 'c'])
    expect(ids(reduceVideo(base(), { type: 'clip/add', clip: clip('c', 2), at: 0 }))).toEqual(['c', 'a', 'b'])
  })

  it('clamps an absurd insertion index rather than leaving a hole', () => {
    expect(ids(reduceVideo(base(), { type: 'clip/add', clip: clip('c', 2), at: 99 }))).toEqual(['a', 'b', 'c'])
    expect(ids(reduceVideo(base(), { type: 'clip/add', clip: clip('c', 2), at: -5 }))).toEqual(['c', 'a', 'b'])
  })

  it('removes', () => {
    expect(ids(reduceVideo(base(), { type: 'clip/remove', id: 'a' }))).toEqual(['b'])
  })

  it('reorders, and is a no-op when the position does not change', () => {
    expect(ids(reduceVideo(base(), { type: 'clip/reorder', id: 'a', to: 1 }))).toEqual(['b', 'a'])
    const before = base()
    expect(reduceVideo(before, { type: 'clip/reorder', id: 'a', to: 0 })).toBe(before)
  })

  it('replaces the source and re-clamps the window against the new one', () => {
    // A shorter replacement must not leave a trim pointing past its end.
    const next = reduceVideo(base(), {
      type: 'clip/replace',
      id: 'b',
      source: 'file:///short.mp4',
      metadata: { duration: 2 * SEC },
    })
    expect(next.clips[1]!.sourceOut).toBe(2 * SEC)
    expect(clipDuration(next.clips[1]!)).toBe(2 * SEC)
  })

  it('trims, rippling everything after it', () => {
    const next = reduceVideo(base(), { type: 'clip/trim', id: 'a', sourceOut: 2 * SEC })
    expect(sequenceDuration(next)).toBe(8 * SEC)
    expect(layout(next)[1]!.start).toBe(2 * SEC)
  })

  it('refuses a trim that would collapse the clip', () => {
    const next = reduceVideo(base(), { type: 'clip/trim', id: 'a', sourceOut: 0 })
    expect(next.clips[0]!.sourceOut - next.clips[0]!.sourceIn).toBeGreaterThanOrEqual(MIN_CLIP_MICROS)
  })

  it('splits into two clips that together fill the original', () => {
    const before = base()
    const next = reduceVideo(before, { type: 'clip/split', id: 'a', at: 1 * SEC, newId: 'a2' })
    expect(ids(next)).toEqual(['a', 'a2', 'b'])
    expect(sequenceDuration(next)).toBe(sequenceDuration(before))
    expect(next.clips[0]!.sourceOut).toBe(1 * SEC)
    expect(next.clips[1]!.sourceIn).toBe(1 * SEC)
  })

  it('refuses a split at an edge rather than making a sliver', () => {
    const before = base()
    expect(reduceVideo(before, { type: 'clip/split', id: 'a', at: 0 })).toBe(before)
    expect(reduceVideo(before, { type: 'clip/split', id: 'a', at: 4 * SEC })).toBe(before)
  })

  it('patches, but never the id or the kind', () => {
    const next = reduceVideo(base(), {
      type: 'clip/patch',
      id: 'a',
      patch: { opacity: 0.5, id: 'hacked', kind: 'photo' } as never,
    })
    expect(next.clips[0]).toMatchObject({ id: 'a', kind: 'video', opacity: 0.5 })
  })

  it('routes a patched trim and speed through the same clamps', () => {
    // There must be no way in that skips the rules the dedicated commands apply.
    const next = reduceVideo(base(), {
      type: 'clip/patch',
      id: 'a',
      patch: { sourceOut: 99 * SEC, speed: -3 },
    })
    expect(next.clips[0]!.sourceOut).toBe(4 * SEC)
    expect(next.clips[0]!.speed).toBe(1)
  })
})

describe('overlays', () => {
  const withOverlay = () => project({ clips: [clip('a', 10)], overlays: [overlay('o', 1 * SEC, 2 * SEC)] })

  it('adds, moves, trims and removes', () => {
    let p = reduceVideo(withOverlay(), { type: 'overlay/add', overlay: overlay('o2', 0, SEC) })
    expect(p.overlays.map((o) => o.id)).toEqual(['o', 'o2'])
    p = reduceVideo(p, { type: 'overlay/move', id: 'o', start: 5 * SEC })
    expect(p.overlays[0]!.start).toBe(5 * SEC)
    p = reduceVideo(p, { type: 'overlay/trim', id: 'o', duration: 3 * SEC })
    expect(p.overlays[0]!.duration).toBe(3 * SEC)
    p = reduceVideo(p, { type: 'overlay/remove', id: 'o' })
    expect(p.overlays.map((o) => o.id)).toEqual(['o2'])
  })

  it('is not dragged along when a clip beneath it is trimmed', () => {
    // An overlay is pinned to a moment, not to a position in the sequence.
    const p = reduceVideo(withOverlay(), { type: 'clip/trim', id: 'a', sourceOut: 2 * SEC })
    expect(p.overlays[0]!.start).toBe(1 * SEC)
  })

  it('ignores a non-integer or negative start', () => {
    const before = withOverlay()
    expect(reduceVideo(before, { type: 'overlay/move', id: 'o', start: 1.5 })).toBe(before)
    expect(reduceVideo(before, { type: 'overlay/move', id: 'o', start: -1 })).toBe(before)
  })

  it('never trims an overlay to nothing', () => {
    const p = reduceVideo(withOverlay(), { type: 'overlay/trim', id: 'o', duration: 0 })
    expect(p.overlays[0]!.duration).toBeGreaterThanOrEqual(MIN_CLIP_MICROS)
  })
})

describe('audio', () => {
  const withAudio = () => project({ clips: [clip('a', 10)], audio: [audio('m', 0, 30)] })

  it('adds, moves, trims and removes', () => {
    let p = reduceVideo(withAudio(), { type: 'audio/add', item: audio('m2', 0, 5) })
    expect(p.audio.map((a) => a.id)).toEqual(['m', 'm2'])
    p = reduceVideo(p, { type: 'audio/move', id: 'm', start: 2 * SEC })
    expect(p.audio[0]!.start).toBe(2 * SEC)
    p = reduceVideo(p, { type: 'audio/trim', id: 'm', sourceIn: 5 * SEC, sourceOut: 9 * SEC })
    expect(p.audio[0]).toMatchObject({ sourceIn: 5 * SEC, sourceOut: 9 * SEC })
    p = reduceVideo(p, { type: 'audio/remove', id: 'm' })
    expect(p.audio.map((a) => a.id)).toEqual(['m2'])
  })

  it('keeps the window inside the source and in order', () => {
    const p = reduceVideo(withAudio(), { type: 'audio/trim', id: 'm', sourceOut: 999 * SEC })
    expect(p.audio[0]!.sourceOut).toBe(30 * SEC)
    const crossed = reduceVideo(withAudio(), { type: 'audio/trim', id: 'm', sourceIn: 20 * SEC, sourceOut: 5 * SEC })
    expect(crossed.audio[0]!.sourceOut).toBeGreaterThanOrEqual(crossed.audio[0]!.sourceIn)
  })

  it('patches gain but never the id or kind', () => {
    const p = reduceVideo(withAudio(), {
      type: 'audio/patch',
      id: 'm',
      patch: { gain: 0.25, id: 'hacked', kind: 'voice' } as never,
    })
    expect(p.audio[0]).toMatchObject({ id: 'm', kind: 'music', gain: 0.25 })
  })
})

describe('project', () => {
  it('patches only the fields it is allowed to', () => {
    const before = base()
    const after = reduceVideo(before, { type: 'project/patch', patch: { fps: 60 } })
    expect(after.fps).toBe(60)
    // The timeline itself is untouched — the same array, not a copy.
    expect(after.clips).toBe(before.clips)
    expect(after.overlays).toBe(before.overlays)
    expect(after.audio).toBe(before.audio)
  })
})
