import { describe, expect, it } from 'vitest'
import { createVideoClip, createVideoProject } from '../src/project'
import { playlistOf, projectTimeToWindow, windowToProjectTime } from '../src/playlist'

/**
 * Global timeline time in, `{windowIndex, local}` out — and never global time
 * handed to a player as though it were window-local.
 *
 * That mistake is silent. A player given a global position for a window it is
 * already inside clamps to the end of that clip and reports a perfectly
 * plausible number, so the only symptom is a seek that lands somewhere odd. The
 * measured case is pinned below to the microsecond.
 */

const ms = (value: number) => value * 1000

/** Two clips, the first ending at 6998 ms, as measured on the device. */
function twoClips(secondDurationMs = 8000) {
  return playlistOf(
    createVideoProject({
      clips: [
        createVideoClip('video', { kind: 'uri', uri: 'file:///1.mp4' }, { duration: ms(6998) }),
        createVideoClip(
          'video',
          { kind: 'uri', uri: 'file:///2.mp4' },
          { duration: ms(secondDurationMs) },
        ),
      ],
    }),
  )
}

describe('the measured case', () => {
  it('maps global 7619 ms to window 1 at 621 ms, never 6211 ms', () => {
    const { items } = twoClips()
    const target = projectTimeToWindow(items, ms(7619))

    expect(target).not.toBeNull()
    expect(target!.windowIndex).toBe(1)
    expect(target!.positionUs).toBe(ms(621))
    // The failure it replaces: the global time surviving into the window, where
    // a player clamps it to the clip's own end and reports that instead.
    expect(target!.positionUs).not.toBe(ms(6211))
    expect(target!.positionUs).not.toBe(ms(7619))
  })

  it('maps global 5940 ms to window 0, which is what already worked', () => {
    const { items } = twoClips()
    const target = projectTimeToWindow(items, ms(5940))
    expect(target).toEqual({ windowIndex: 0, positionUs: ms(5940) })
  })

  it('round-trips both back to the global time they came from', () => {
    const { items } = twoClips()
    for (const globalMs of [5940, 7619]) {
      const target = projectTimeToWindow(items, ms(globalMs))!
      expect(windowToProjectTime(items, target.windowIndex, target.positionUs)).toBe(ms(globalMs))
    }
  })
})

describe('crossing the seam', () => {
  const { items } = twoClips()

  it('goes forward across it', () => {
    expect(projectTimeToWindow(items, ms(6900))!.windowIndex).toBe(0)
    expect(projectTimeToWindow(items, ms(7100))!.windowIndex).toBe(1)
  })

  it('goes back across it', () => {
    // The same boundary from the other side, because a scrub crosses both ways
    // and an asymmetric mapping only shows up in one direction.
    expect(projectTimeToWindow(items, ms(7100))!.windowIndex).toBe(1)
    expect(projectTimeToWindow(items, ms(6900))!.windowIndex).toBe(0)
  })

  it('puts the exact boundary in the second window at zero', () => {
    // Half-open spans: the instant a clip ends is the instant the next begins,
    // and exactly one of them may answer.
    expect(projectTimeToWindow(items, ms(6998))).toEqual({ windowIndex: 1, positionUs: 0 })
  })

  it('puts one microsecond before the boundary at the end of the first', () => {
    const target = projectTimeToWindow(items, ms(6998) - 1)!
    expect(target.windowIndex).toBe(0)
    expect(target.positionUs).toBe(ms(6998) - 1)
  })

  it('clamps past the end to the final window', () => {
    const target = projectTimeToWindow(items, ms(999_999))!
    expect(target.windowIndex).toBe(1)
    expect(target.positionUs).toBe(ms(8000))
  })

  it('clamps before the start to the first window', () => {
    expect(projectTimeToWindow(items, 0)).toEqual({ windowIndex: 0, positionUs: 0 })
  })
})

describe('trims move the seam', () => {
  it('measures the local position from the clip’s own in-point', () => {
    // A trimmed clip's window is 0-based at its in-point, because that is what
    // Media3's clipping configuration makes it. Passing a source-absolute
    // position here would land the seek `sourceIn` too late.
    const project = createVideoProject({
      clips: [
        createVideoClip('video', { kind: 'uri', uri: 'file:///1.mp4' }, { duration: ms(10_000) }),
        createVideoClip('video', { kind: 'uri', uri: 'file:///2.mp4' }, { duration: ms(10_000) }),
      ],
    })
    // Trim the first clip to 2000–6000 ms: a 4000 ms span on the timeline.
    project.clips[0]!.sourceIn = ms(2000)
    project.clips[0]!.sourceOut = ms(6000)
    const { items } = playlistOf(project)

    expect(items[0]!.timelineEndUs).toBe(ms(4000))
    // 1000 ms into the timeline is 1000 ms into the *clipped* window.
    expect(projectTimeToWindow(items, ms(1000))).toEqual({ windowIndex: 0, positionUs: ms(1000) })
    // And the seam has moved to 4000 ms.
    expect(projectTimeToWindow(items, ms(4000))).toEqual({ windowIndex: 1, positionUs: 0 })
  })

  it('round-trips through a trim', () => {
    const project = createVideoProject({
      clips: [
        createVideoClip('video', { kind: 'uri', uri: 'file:///1.mp4' }, { duration: ms(10_000) }),
      ],
    })
    project.clips[0]!.sourceIn = ms(2000)
    project.clips[0]!.sourceOut = ms(6000)
    const { items } = playlistOf(project)

    for (const globalMs of [0, 1500, 3999]) {
      const target = projectTimeToWindow(items, ms(globalMs))!
      expect(windowToProjectTime(items, target.windowIndex, target.positionUs)).toBe(ms(globalMs))
    }
  })
})

describe('speed scales the local position', () => {
  it('asks for twice the source time on a 2× clip', () => {
    // A 2× clip occupies half the timeline it takes source to fill, so one
    // second of timeline is two seconds into the source window.
    const project = createVideoProject({
      clips: [
        createVideoClip('video', { kind: 'uri', uri: 'file:///1.mp4' }, { duration: ms(8000) }),
        createVideoClip('video', { kind: 'uri', uri: 'file:///2.mp4' }, { duration: ms(8000) }),
      ],
    })
    project.clips[0]!.speed = 2
    const { items } = playlistOf(project)

    // 8000 ms of source at 2× is 4000 ms of timeline.
    expect(items[0]!.timelineEndUs).toBe(ms(4000))
    expect(projectTimeToWindow(items, ms(1000))).toEqual({ windowIndex: 0, positionUs: ms(2000) })
    // And the seam is at 4000 ms of timeline.
    expect(projectTimeToWindow(items, ms(4000))).toEqual({ windowIndex: 1, positionUs: 0 })
  })

  it('halves it on a 0.5× clip', () => {
    const project = createVideoProject({
      clips: [
        createVideoClip('video', { kind: 'uri', uri: 'file:///1.mp4' }, { duration: ms(4000) }),
        createVideoClip('video', { kind: 'uri', uri: 'file:///2.mp4' }, { duration: ms(4000) }),
      ],
    })
    project.clips[0]!.speed = 0.5
    const { items } = playlistOf(project)

    expect(items[0]!.timelineEndUs).toBe(ms(8000))
    expect(projectTimeToWindow(items, ms(4000))).toEqual({ windowIndex: 0, positionUs: ms(2000) })
  })

  it('round-trips through mixed speeds across a seam', () => {
    const project = createVideoProject({
      clips: [
        createVideoClip('video', { kind: 'uri', uri: 'file:///1.mp4' }, { duration: ms(6000) }),
        createVideoClip('video', { kind: 'uri', uri: 'file:///2.mp4' }, { duration: ms(6000) }),
      ],
    })
    project.clips[0]!.speed = 2
    project.clips[1]!.speed = 0.5
    const { items } = playlistOf(project)

    for (const globalMs of [0, 1000, 2999, 3000, 6000, 14_999]) {
      const target = projectTimeToWindow(items, ms(globalMs))!
      const back = windowToProjectTime(items, target.windowIndex, target.positionUs)
      // Within a microsecond: the two directions divide and multiply by the same
      // speed, and a rounding difference would creep over a long timeline.
      expect(Math.abs(back! - ms(globalMs))).toBeLessThanOrEqual(1)
    }
  })
})

describe('three clips, so a middle window is not a special case', () => {
  it('maps into the middle window with a local offset', () => {
    const { items } = playlistOf(
      createVideoProject({
        clips: [
          createVideoClip('video', { kind: 'uri', uri: 'file:///1.mp4' }, { duration: ms(3000) }),
          createVideoClip('video', { kind: 'uri', uri: 'file:///2.mp4' }, { duration: ms(4000) }),
          createVideoClip('video', { kind: 'uri', uri: 'file:///3.mp4' }, { duration: ms(5000) }),
        ],
      }),
    )
    expect(projectTimeToWindow(items, ms(5000))).toEqual({ windowIndex: 1, positionUs: ms(2000) })
    expect(projectTimeToWindow(items, ms(7000))).toEqual({ windowIndex: 2, positionUs: 0 })
    expect(projectTimeToWindow(items, ms(11_999))).toEqual({
      windowIndex: 2,
      positionUs: ms(4999),
    })
  })
})
