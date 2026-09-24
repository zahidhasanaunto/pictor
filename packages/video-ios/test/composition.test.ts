import { describe, expect, it } from 'vitest'
import {
  clipAt,
  compositionDurationUs,
  type CompositionClip,
} from '../src/composition'

const clip = (
  uri: string,
  inUs: number,
  outUs: number,
  speed = 1,
): CompositionClip => ({ uri, sourceInUs: inUs, sourceOutUs: outUs, speed })

describe('where a composition time falls', () => {
  // Three trimmed clips, the middle one at double speed: 2 s + 1 s + 2 s.
  const clips = [
    clip('a', 1_000_000, 3_000_000),
    clip('b', 0, 2_000_000, 2),
    clip('c', 500_000, 2_500_000),
  ]

  it('adds up the timeline each clip contributes', () => {
    expect(compositionDurationUs(clips)).toBe(5_000_000)
  })

  it('maps the start of the composition to the first clip start', () => {
    expect(clipAt(clips, 0)).toEqual({ index: 0, sourceUs: 1_000_000 })
  })

  it('maps a time inside the first clip', () => {
    expect(clipAt(clips, 1_500_000)).toEqual({ index: 0, sourceUs: 2_500_000 })
  })

  it('puts the instant *before* a boundary in the earlier clip', () => {
    // The boundary case slice 2 has to get right: one microsecond either side
    // is a different clip, and a picture that shows the wrong one is the
    // failure being looked for.
    expect(clipAt(clips, 1_999_999)?.index).toBe(0)
  })

  it('puts the boundary itself in the later clip', () => {
    expect(clipAt(clips, 2_000_000)).toEqual({ index: 1, sourceUs: 0 })
  })

  it('advances through a sped-up clip at its rate', () => {
    // Half a second of timeline is one second of source at 2x.
    expect(clipAt(clips, 2_500_000)).toEqual({ index: 1, sourceUs: 1_000_000 })
  })

  it('crosses the second boundary into the last clip', () => {
    expect(clipAt(clips, 3_000_000)).toEqual({ index: 2, sourceUs: 500_000 })
  })

  it('reports nothing past the end', () => {
    expect(clipAt(clips, 5_000_000)).toBeNull()
  })

  it('treats a nonsense speed as unchanged rather than dividing by zero', () => {
    expect(compositionDurationUs([clip('a', 0, 1_000_000, 0)])).toBe(1_000_000)
  })
})
