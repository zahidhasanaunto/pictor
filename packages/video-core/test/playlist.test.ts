import { describe, expect, it } from 'vitest'
import {
  playableDuration,
  playlistOf,
  projectTimeToWindow,
  windowToProjectTime,
  type PlaylistItem,
} from '../src/playlist'
import { projectDuration } from '../src/timeline'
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

/** The items alone, for the cases that are only about mapping. */
function windows(p: VideoProject) {
  return playlistOf(p).items
}

describe('playlistOf', () => {
  it('is empty for an empty project', () => {
    expect(playlistOf(project())).toEqual({ items: [], unsupported: [] })
  })

  it('carries each clip in project order, with its trim as clipping bounds', () => {
    const items = windows(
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
    const [item] = windows(project(clip('a', 10, { speed: 2 })))
    // Ten seconds of source at 2x occupies five on the timeline; the window
    // taken from the source is still the whole ten.
    expect(item?.startUs).toBe(0)
    expect(item?.endUs).toBe(10 * S)
    expect(item?.timelineEndUs).toBe(5 * S)
    expect(item?.speed).toBe(2)
  })

  it('reports a photo rather than silently dropping it', () => {
    const photo = createVideoClip('photo', { kind: 'uri', uri: 'file:///p.jpg' }, {}, { id: 'p' })
    const result = playlistOf(project(clip('a', 4), photo, clip('b', 4)))
    expect(result.items.map((i) => i.clipId)).toEqual(['a', 'b'])
    expect(result.unsupported).toHaveLength(1)
    expect(result.unsupported[0]).toMatchObject({ clipId: 'p', reason: 'photo-unsupported' })
    // The message has to say why, because the caller is being asked to refuse.
    expect(result.unsupported[0]?.message).toContain('ImageRenderer')
  })

  it('exposes the divergence a dropped clip would cause', () => {
    const photo = createVideoClip(
      'photo',
      { kind: 'uri', uri: 'file:///p.jpg' },
      {},
      { id: 'p', sourceOut: 3 * S },
    )
    const p = project(clip('a', 4), photo, clip('b', 4))
    const result = playlistOf(p)
    // The timeline says 11 s; the player would produce 8. That difference is
    // exactly the thing a silent skip would hide — and note that the last
    // window still *ends* at 11 s, so any end-based measure would report no
    // divergence at all while three seconds never play.
    expect(projectDuration(p)).toBe(11 * S)
    expect(playableDuration(result)).toBe(8 * S)
    expect(result.items[result.items.length - 1]?.timelineEndUs).toBe(11 * S)
    expect(result.unsupported).toHaveLength(1)
  })

  it('keeps timeline spans aligned with the project even when a photo is skipped', () => {
    const photo = createVideoClip(
      'photo',
      { kind: 'uri', uri: 'file:///p.jpg' },
      {},
      { id: 'p', sourceOut: 3 * S },
    )
    const items = windows(project(clip('a', 4), photo, clip('b', 4)))
    // 'b' starts at 7 s on the timeline — after the photo's 3 s — even though
    // it is the second *window*. Conflating the two is how a seam lands in the
    // wrong place.
    expect(items[1]?.timelineStartUs).toBe(7 * S)
  })

  it('reports clips whose trim leaves nothing', () => {
    const empty = clip('a', 10, { sourceIn: 4 * S, sourceOut: 4 * S })
    const result = playlistOf(project(empty, clip('b', 5)))
    expect(result.items).toHaveLength(1)
    expect(result.unsupported[0]).toMatchObject({ reason: 'empty-window' })
  })
})

describe('projectTimeToWindow', () => {
  const items = windows(project(clip('a', 4), clip('b', 6), clip('c', 2)))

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
    const trimmed = windows(project(clip('a', 10, { sourceIn: 2 * S, sourceOut: 6 * S })))
    // Media3 clipping positions are relative to the clipping start, so one
    // second into the clip is one second into the *window*, not three into the
    // source.
    expect(projectTimeToWindow(trimmed, 1 * S)).toEqual({ windowIndex: 0, positionUs: 1 * S })
  })

  it('scales the offset by speed', () => {
    const fast = windows(project(clip('a', 10, { speed: 2 })))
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
  const items = windows(project(clip('a', 4), clip('b', 6)))

  it('is the exact inverse of projectTimeToWindow', () => {
    for (const t of [0, 1 * S, 3_999_999, 4 * S, 7 * S, 10 * S - 1]) {
      const window = projectTimeToWindow(items, t)!
      expect(windowToProjectTime(items, window.windowIndex, window.positionUs)).toBe(t)
    }
  })

  it('round-trips through speed without drift', () => {
    const fast = windows(project(clip('a', 10, { speed: 2 }), clip('b', 4)))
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
