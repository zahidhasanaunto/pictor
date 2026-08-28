import { describe, expect, it } from 'vitest'
import {
  activeAt,
  clampTrim,
  clipAt,
  clipDuration,
  layout,
  projectDuration,
  sequenceDuration,
  sourceToTimeline,
  splitPoint,
  timelineToSource,
  MIN_CLIP_MICROS,
} from '../src'
import { audio, clip, overlay, photo, project, SEC } from './helpers'

const twoClips = () => project({ clips: [clip('a', 4), clip('b', 6)] })

describe('layout — position is derived, never stored', () => {
  it('places clips end to end', () => {
    expect(layout(twoClips()).map((p) => [p.clip.id, p.start, p.end])).toEqual([
      ['a', 0, 4 * SEC],
      ['b', 4 * SEC, 10 * SEC],
    ])
  })

  it('ripples: trimming the first moves every later clip', () => {
    // The reason a clip stores its window into its source rather than its
    // position — nothing later has to be rewritten.
    const trimmed = project({ clips: [clip('a', 4, { sourceOut: 2 * SEC }), clip('b', 6)] })
    expect(layout(trimmed).map((p) => p.start)).toEqual([0, 2 * SEC])
  })

  it('is empty for an empty sequence', () => {
    expect(layout(project())).toEqual([])
    expect(sequenceDuration(project())).toBe(0)
  })
})

describe('speed changes duration without touching the window', () => {
  it('divides: a 4s window at 2x fills 2s', () => {
    expect(clipDuration(clip('a', 4, { speed: 2 }))).toBe(2 * SEC)
    expect(clipDuration(clip('a', 4, { speed: 0.5 }))).toBe(8 * SEC)
  })

  it('leaves the source window alone', () => {
    const fast = clip('a', 4, { speed: 2 })
    expect(fast.sourceOut - fast.sourceIn).toBe(4 * SEC)
  })

  it('treats a nonsensical speed as 1 rather than dividing by zero', () => {
    expect(clipDuration(clip('a', 4, { speed: 0 }))).toBe(4 * SEC)
    expect(clipDuration(clip('a', 4, { speed: -1 }))).toBe(4 * SEC)
    expect(clipDuration(clip('a', 4, { speed: Number.NaN }))).toBe(4 * SEC)
  })
})

describe('projectDuration follows the project duration policy', () => {
  it('is the sequence when nothing outlasts it', () => {
    expect(projectDuration(twoClips())).toBe(10 * SEC)
  })

  it('is still the sequence when an overlay outlasts the last clip', () => {
    // The default is the Reels rule: the picture decides where the piece ends.
    // These two cases previously asserted the opposite, which made "add music"
    // silently lengthen the video with black.
    const p = project({ clips: [clip('a', 4)], overlays: [overlay('o', 3 * SEC, 5 * SEC)] })
    expect(projectDuration(p)).toBe(4 * SEC)
  })

  it('is still the sequence when a sound outlasts the picture', () => {
    const p = project({ clips: [clip('a', 4)], audio: [audio('m', 0, 30)] })
    expect(projectDuration(p)).toBe(4 * SEC)
  })

  it('extends past the picture only when the project asks it to', () => {
    // A voice-over running past the last clip is part of the piece when the
    // host says so — which it now has to say.
    const p = project({
      durationPolicy: 'extend',
      clips: [clip('a', 4)],
      audio: [audio('m', 0, 30)],
    })
    expect(projectDuration(p)).toBe(30 * SEC)
  })
})

describe('clipAt — the boundary rule', () => {
  const p = twoClips()

  it('is half-open, so a seam hands over cleanly', () => {
    // At exactly 4s the second clip owns the frame, not both and not neither.
    expect(clipAt(p, 4 * SEC - 1)?.placement.clip.id).toBe('a')
    expect(clipAt(p, 4 * SEC)?.placement.clip.id).toBe('b')
  })

  it('shows the last frame at the very end rather than nothing', () => {
    // The one deliberate exception to half-open: seeking to the end of the
    // timeline should show the final frame.
    expect(clipAt(p, 10 * SEC)?.placement.clip.id).toBe('b')
  })

  it('clamps outside the timeline instead of returning null', () => {
    expect(clipAt(p, -5 * SEC)?.placement.clip.id).toBe('a')
    expect(clipAt(p, 99 * SEC)?.placement.clip.id).toBe('b')
  })

  it('is null only when there is no sequence at all', () => {
    expect(clipAt(project(), 0)).toBeNull()
  })

  it('reports where to read in the source, accounting for the trim', () => {
    const trimmed = project({ clips: [clip('a', 10, { sourceIn: 2 * SEC, sourceOut: 6 * SEC })] })
    expect(clipAt(trimmed, 0)?.sourceTime).toBe(2 * SEC)
    expect(clipAt(trimmed, 1 * SEC)?.sourceTime).toBe(3 * SEC)
  })
})

describe('source ↔ timeline mapping', () => {
  it('round-trips at every point, at any speed', () => {
    for (const speed of [1, 2, 0.5, 1.75]) {
      const p = project({ clips: [clip('a', 10, { sourceIn: 1 * SEC, sourceOut: 9 * SEC, speed })] })
      const placement = layout(p)[0]!
      for (let t = placement.start; t <= placement.end; t += 97_000) {
        const back = sourceToTimeline(placement, timelineToSource(placement, t))
        expect(Math.abs(back - t)).toBeLessThanOrEqual(1) // one µs of rounding
      }
    }
  })

  it('starts at the trim point, not at zero', () => {
    const p = project({ clips: [clip('a', 10, { sourceIn: 3 * SEC })] })
    const placement = layout(p)[0]!
    expect(timelineToSource(placement, 0)).toBe(3 * SEC)
    expect(sourceToTimeline(placement, 3 * SEC)).toBe(0)
  })
})

describe('activeAt', () => {
  const p = project({
    clips: [clip('a', 5)],
    overlays: [overlay('o1', 1 * SEC, 2 * SEC), overlay('o2', 4 * SEC, 2 * SEC)],
    audio: [audio('m', 0, 10)],
  })

  it('reports only what is on screen at that moment', () => {
    expect(activeAt(p, 0).overlays.map((o) => o.id)).toEqual([])
    expect(activeAt(p, 1.5 * SEC).overlays.map((o) => o.id)).toEqual(['o1'])
    expect(activeAt(p, 4.5 * SEC).overlays.map((o) => o.id)).toEqual(['o2'])
  })

  it('uses the same half-open rule, so nothing flashes for one frame', () => {
    expect(activeAt(p, 1 * SEC).overlays.map((o) => o.id)).toEqual(['o1'])
    expect(activeAt(p, 3 * SEC).overlays.map((o) => o.id)).toEqual([])
  })

  it('reports where to read each active sound', () => {
    const active = activeAt(p, 2 * SEC)
    expect(active.audio).toHaveLength(1)
    expect(active.audio[0]!.sourceTime).toBe(2 * SEC)
  })

  it('gives the clip and its source time together', () => {
    expect(activeAt(p, 2 * SEC).clip?.placement.clip.id).toBe('a')
    expect(activeAt(p, 2 * SEC).clip?.sourceTime).toBe(2 * SEC)
  })
})

describe('clampTrim', () => {
  const source = clip('a', 10)

  it('keeps the window inside the source', () => {
    expect(clampTrim(source, { sourceOut: 99 * SEC }).sourceOut).toBe(10 * SEC)
    expect(clampTrim(source, { sourceIn: -5 * SEC }).sourceIn).toBe(0)
  })

  it('never lets the window collapse below the minimum', () => {
    const tight = clampTrim(source, { sourceIn: 10 * SEC })
    expect(tight.sourceOut - tight.sourceIn).toBeGreaterThanOrEqual(MIN_CLIP_MICROS)
  })

  it('yields on whichever edge moved, so the other stays put', () => {
    // Dragging the left handle past the right should move the left handle, not
    // silently relocate the right one the user did not touch.
    const movedIn = clampTrim(source, { sourceIn: 10 * SEC })
    expect(movedIn.sourceOut).toBe(10 * SEC)
    const movedOut = clampTrim(source, { sourceOut: 0 })
    expect(movedOut.sourceIn).toBe(0)
  })

  it('ignores a non-integer or absurd request rather than storing it', () => {
    expect(clampTrim(source, { sourceIn: 1.5 as never }).sourceIn).toBe(source.sourceIn)
    expect(clampTrim(source, { sourceIn: Number.NaN as never }).sourceIn).toBe(source.sourceIn)
  })

  it('allows an unbounded window when the source length is unknown', () => {
    const unknown = photo('p')
    expect(clampTrim(unknown, { sourceOut: 60 * SEC }).sourceOut).toBe(60 * SEC)
  })
})

describe('splitPoint refuses rather than producing a sliver', () => {
  const p = twoClips()

  it('finds the source time for a split inside a clip', () => {
    const point = splitPoint(p, 'a', 2 * SEC)
    expect(point?.sourceTime).toBe(2 * SEC)
  })

  it('refuses at either edge', () => {
    expect(splitPoint(p, 'a', 0)).toBeNull()
    expect(splitPoint(p, 'a', 4 * SEC)).toBeNull()
  })

  it('refuses when either side would be shorter than the minimum', () => {
    expect(splitPoint(p, 'a', MIN_CLIP_MICROS - 1)).toBeNull()
    expect(splitPoint(p, 'a', 4 * SEC - MIN_CLIP_MICROS + 1)).toBeNull()
  })

  it('is null for an unknown clip', () => {
    expect(splitPoint(p, 'nope', 1 * SEC)).toBeNull()
  })

  it('accounts for speed when mapping the split into the source', () => {
    const fast = project({ clips: [clip('a', 10, { speed: 2 })] })
    // The clip fills 5s of timeline; halfway through is 5s into the source.
    expect(splitPoint(fast, 'a', 2.5 * SEC)?.sourceTime).toBe(5 * SEC)
  })
})
