import {
  createVideoClip,
  createVideoProject,
  createVideoStore,
  MICROS_PER_SECOND,
  projectDuration,
  projectTimeToWindow,
  playlistOf,
  windowToProjectTime,
  type VideoStore,
} from '@pictor-sdk/video-core'
import { beforeEach, describe, expect, it } from 'vitest'
import { createSpeedSession, durationAtSpeed, type SpeedSession } from '../src/speedSession'

const S = MICROS_PER_SECOND

let store: VideoStore
let session: SpeedSession

const speedOf = (id: string) =>
  store.getState().project.clips.find((c) => c.id === id)!.speed
const duration = () => projectDuration(store.getState().project)

beforeEach(() => {
  store = createVideoStore(
    createVideoProject({
      clips: [
        createVideoClip('video', 'a', { duration: 20 * S }, { id: 'a' }),
        createVideoClip('video', 'b', { duration: 10 * S }, { id: 'b' }),
      ],
    }),
  )
  session = createSpeedSession(store)
})

describe('speed applies live inside one batch', () => {
  it('changes the project duration while the finger is still down', () => {
    // Measured: 0:27 became 0:11 mid-drag. The timeline the user is looking at
    // has to be the timeline they will get.
    expect(duration()).toBe(30 * S)
    session.begin('a')
    session.preview(2)
    expect(speedOf('a')).toBe(2)
    expect(duration(), 'a 20 s clip at 2x occupies 10 s').toBe(20 * S)
  })

  it('records exactly one entry for the whole visit', () => {
    session.begin('a')
    // Every value the slider passed through, as a real drag would report.
    for (const speed of [1.2, 1.6, 2.4, 3.1, 2]) session.preview(speed)
    session.commit()
    expect(speedOf('a')).toBe(2)

    store.dispatch({ type: 'history/undo' })
    expect(speedOf('a'), 'one undo restores everything').toBe(1)
    expect(duration()).toBe(30 * S)
    expect(store.getState().canUndo, 'and nothing is left behind').toBe(false)
  })

  it('records nothing when Done is pressed without moving the slider', () => {
    session.begin('a')
    session.commit()
    expect(store.getState().canUndo).toBe(false)
  })
})

describe('cancel restores exactly', () => {
  it('puts back the speed, the duration and the position', () => {
    store.seek(28 * S)
    const before = { speed: speedOf('a'), duration: duration(), playhead: 28 * S }

    session.begin('a')
    session.preview(5)
    // The project is now much shorter, so the playhead was pulled back.
    expect(duration()).toBe(14 * S)
    expect(store.getState().playheadUs).toBeLessThan(before.playhead)

    session.cancel()
    expect(speedOf('a')).toBe(before.speed)
    expect(duration()).toBe(before.duration)
    expect(store.getState().canUndo).toBe(false)
  })

  it('leaves no open batch, so the next edit is its own entry', () => {
    session.begin('a')
    session.preview(4)
    session.cancel()

    store.dispatch({ type: 'clip/remove', id: 'b' })
    store.dispatch({ type: 'history/undo' })
    expect(store.getState().project.clips.map((c) => c.id)).toEqual(['a', 'b'])
  })

  it('is what an unmount mid-session must do', () => {
    session.begin('a')
    session.preview(7)
    session.cancel()
    expect(speedOf('a')).toBe(1)
  })
})

describe('the playhead stays valid when the clip shrinks', () => {
  it('never sits past the end of a shortened project', () => {
    store.seek(30 * S)
    session.begin('a')
    for (const speed of [2, 4, 8, 10]) {
      session.preview(speed)
      expect(store.getState().playheadUs).toBeLessThanOrEqual(duration())
    }
  })

  it('does not drag the playhead back when the clip grows', () => {
    store.seek(5 * S)
    session.begin('a')
    session.preview(0.5)
    // A slower clip is longer, so nothing needed clamping.
    expect(store.getState().playheadUs).toBe(5 * S)
    expect(duration()).toBe(50 * S)
  })
})

describe('project time maps to source time at every speed', () => {
  // The mapping is what the player seeks with. If it drifts at 10x, a seek
  // lands in the wrong place only for fast clips, which is the kind of thing
  // that gets blamed on the decoder.
  it.each([0.1, 1, 2, 5, 10])('round-trips at %s×', (speed) => {
    session.begin('a')
    session.preview(speed)
    session.commit()

    const items = playlistOf(store.getState().project).items
    const total = duration()
    for (const t of [0, Math.floor(total / 3), Math.floor(total / 2), total - 1]) {
      const window = projectTimeToWindow(items, t)!
      expect(windowToProjectTime(items, window.windowIndex, window.positionUs)).toBe(t)
    }
  })

  it('keeps the source window intact whatever the speed', () => {
    // Speed changes how long a clip occupies, never which part of the source it
    // shows. Baking speed into the trim would lose the original window.
    session.begin('a')
    session.preview(5)
    session.commit()
    const clip = store.getState().project.clips[0]!
    expect(clip.sourceIn).toBe(0)
    expect(clip.sourceOut).toBe(20 * S)
    expect(clipDurationOf(clip)).toBe(4 * S)
  })

  it('gives each clip its own speed at the seam', () => {
    // Adjacent clips at different speeds: the playlist must carry both, or the
    // player runs the second at the first's rate.
    session.begin('a')
    session.preview(2)
    session.commit()
    const second = createSpeedSession(store)
    second.begin('b')
    second.preview(0.5)
    second.commit()

    const items = playlistOf(store.getState().project).items
    expect(items.map((i) => i.speed)).toEqual([2, 0.5])
    // And the seam sits where the speeded durations put it: 20/2 = 10 s.
    expect(items[1]!.timelineStartUs).toBe(10 * S)
  })
})

describe('durationAtSpeed previews without applying', () => {
  it('reports the resulting length and changes nothing', () => {
    expect(durationAtSpeed(store, 'a', 4)).toBe(5 * S)
    expect(speedOf('a')).toBe(1)
    expect(duration()).toBe(30 * S)
  })
})

function clipDurationOf(clip: { sourceIn: number; sourceOut: number; speed: number }) {
  return Math.round((clip.sourceOut - clip.sourceIn) / clip.speed)
}
