import { describe, expect, it } from 'vitest'
import {
  playlistOf,
  projectTimeToWindow,
  windowToProjectTime,
  type PlaylistItem,
} from '../src/playlist'
import { createVideoClip, createVideoProject } from '../src/project'
import { MICROS_PER_SECOND } from '../src/time'
import { type VideoClip, type VideoProject } from '../src/types'

const S = MICROS_PER_SECOND

function clip(id: string, seconds: number, init: Partial<VideoClip> = {}): VideoClip {
  return createVideoClip(
    'video',
    { kind: 'uri', uri: `file:///${id}.mp4` },
    { duration: seconds * S },
    { id, ...init },
  )
}

function project(...clips: VideoClip[]): VideoProject {
  return createVideoProject({ clips })
}

describe('playlistOf', () => {
  it('is empty for an empty project', () => {
    expect(playlistOf(project())).toEqual([])
  })

  it('carries each clip in project order, with its trim as clipping bounds', () => {
    const items = playlistOf(
      project(clip('a', 10, { sourceIn: 2 * S, sourceOut: 6 * S }), clip('b', 5)),
    )
    expect(items).toEqual<PlaylistItem[]>([
      {
        clipId: 'a',
        source: { kind: 'uri', uri: 'file:///a.mp4' },
        startUs: 2 * S,
        endUs: 6 * S,
        speed: 1,
        muted: false,
        timelineStartUs: 0,
        timelineEndUs: 4 * S,
      },
      {
        clipId: 'b',
        source: { kind: 'uri', uri: 'file:///b.mp4' },
        startUs: 0,
        endUs: 5 * S,
        speed: 1,
        muted: false,
        timelineStartUs: 4 * S,
        timelineEndUs: 9 * S,
      },
    ])
  })

  it('shortens the timeline span by speed, but never the source window', () => {
    const [item] = playlistOf(project(clip('a', 10, { speed: 2 })))
    // Ten seconds of source at 2x occupies five on the timeline; the window
    // taken from the source is still the whole ten.
    expect(item?.startUs).toBe(0)
    expect(item?.endUs).toBe(10 * S)
    expect(item?.timelineEndUs).toBe(5 * S)
    expect(item?.speed).toBe(2)
  })

  it('skips photos, which no player can render from a URI', () => {
    const photo = createVideoClip('photo', { kind: 'uri', uri: 'file:///p.jpg' }, {}, { id: 'p' })
    const items = playlistOf(project(clip('a', 4), photo, clip('b', 4)))
    expect(items.map((i) => i.clipId)).toEqual(['a', 'b'])
  })

  it('keeps timeline spans aligned with the project even when a photo is skipped', () => {
    const photo = createVideoClip(
      'photo',
      { kind: 'uri', uri: 'file:///p.jpg' },
      {},
      { id: 'p', sourceOut: 3 * S },
    )
    const items = playlistOf(project(clip('a', 4), photo, clip('b', 4)))
    // 'b' starts at 7 s on the timeline — after the photo's 3 s — even though
    // it is the second *window*. Conflating the two is how a seam lands in the
    // wrong place.
    expect(items[1]?.timelineStartUs).toBe(7 * S)
  })

  it('drops clips whose trim leaves nothing', () => {
    const empty = clip('a', 10, { sourceIn: 4 * S, sourceOut: 4 * S })
    expect(playlistOf(project(empty, clip('b', 5)))).toHaveLength(1)
  })
})

describe('projectTimeToWindow', () => {
  const items = playlistOf(project(clip('a', 4), clip('b', 6), clip('c', 2)))

  it('finds the window and the offset inside it', () => {
    expect(projectTimeToWindow(items, 0)).toEqual({ windowIndex: 0, positionUs: 0 })
    expect(projectTimeToWindow(items, 3 * S)).toEqual({ windowIndex: 0, positionUs: 3 * S })
    expect(projectTimeToWindow(items, 5 * S)).toEqual({ windowIndex: 1, positionUs: 1 * S })
    expect(projectTimeToWindow(items, 11 * S)).toEqual({ windowIndex: 2, positionUs: 1 * S })
  })

  it('gives a seam to the clip that starts there, not the one that ends', () => {
    // Half-open [start, end), the same rule the rest of the package uses. Both
    // claiming it shows a frame twice; neither shows a gap.
    expect(projectTimeToWindow(items, 4 * S)).toEqual({ windowIndex: 1, positionUs: 0 })
  })

  it('positions inside the source, past the trim, not from zero', () => {
    const trimmed = playlistOf(project(clip('a', 10, { sourceIn: 2 * S, sourceOut: 6 * S })))
    // Media3 clipping positions are relative to the clipping start, so one
    // second into the clip is one second into the *window*, not three into the
    // source.
    expect(projectTimeToWindow(trimmed, 1 * S)).toEqual({ windowIndex: 0, positionUs: 1 * S })
  })

  it('scales the offset by speed', () => {
    const fast = playlistOf(project(clip('a', 10, { speed: 2 })))
    // Two seconds along a 2x clip is four seconds into its source window.
    expect(projectTimeToWindow(fast, 2 * S)).toEqual({ windowIndex: 0, positionUs: 4 * S })
  })

  it('clamps past the end to the last window, and before the start to the first', () => {
    expect(projectTimeToWindow(items, 999 * S)?.windowIndex).toBe(2)
    expect(projectTimeToWindow(items, -5 * S)).toEqual({ windowIndex: 0, positionUs: 0 })
  })

  it('is null with nothing to play', () => {
    expect(projectTimeToWindow([], 0)).toBeNull()
  })
})

describe('windowToProjectTime', () => {
  const items = playlistOf(project(clip('a', 4), clip('b', 6)))

  it('is the exact inverse of projectTimeToWindow', () => {
    for (const t of [0, 1 * S, 3_999_999, 4 * S, 7 * S, 10 * S - 1]) {
      const window = projectTimeToWindow(items, t)!
      expect(windowToProjectTime(items, window.windowIndex, window.positionUs)).toBe(t)
    }
  })

  it('round-trips through speed without drift', () => {
    const fast = playlistOf(project(clip('a', 10, { speed: 2 }), clip('b', 4)))
    for (const t of [0, 1 * S, 4_999_999, 5 * S, 8 * S]) {
      const window = projectTimeToWindow(fast, t)!
      expect(windowToProjectTime(fast, window.windowIndex, window.positionUs)).toBe(t)
    }
  })

  it('returns null for a window index that is not there', () => {
    expect(windowToProjectTime(items, 9, 0)).toBeNull()
    expect(windowToProjectTime(items, -1, 0)).toBeNull()
  })
})
