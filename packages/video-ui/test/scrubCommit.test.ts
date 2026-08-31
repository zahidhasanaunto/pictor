import {
  clampMicros,
  createVideoClip,
  createVideoProject,
  createVideoStore,
  projectDuration,
} from '@pictor/video-core'
import { describe, expect, it, vi } from 'vitest'
import { advancePlayhead, type PlayheadAnchor } from '../src/useAnimatedPlayhead'
import { scrubTimeAt } from '../src/useTimelineGestures'

/**
 * After a scrub, the store, the player and the drawn line must agree.
 *
 * They did not. The clock's frame callback rewrote the playhead shared value
 * from its own anchor every frame, so a scrub's writes were overwritten before
 * the next paint and the track snapped back on release. Then the sampler
 * re-anchored from a paused player still reporting its pre-seek position, which
 * dragged it back a second time.
 *
 * The rule is ownership: while a gesture holds the playhead the clock writes
 * nothing, and the commit re-anchors before releasing. These tests are that rule
 * written down — the hook itself needs a UI runtime, but the arithmetic and the
 * ordering do not.
 */

const DURATION = 20_000_000
const PPS = 40

/** The clock, reduced to what matters here: an anchor and a hold flag. */
function clock() {
  let held = false
  let anchor: PlayheadAnchor = { projectUs: 0, atMs: 0, rate: 1, playing: false }
  let value = 0
  return {
    get held() {
      return held
    },
    get value() {
      return value
    },
    hold() {
      held = true
    },
    /** What the frame callback does, sixty times a second. */
    frame(nowMs: number) {
      if (held) return
      value = advancePlayhead(anchor, nowMs, DURATION)
    },
    /** What the sampler does when it reads the player. */
    sample(projectUs: number, atMs: number, playing: boolean) {
      if (held) return
      anchor = { projectUs, atMs, rate: 1, playing }
    },
    /** The gesture writing during a drag. */
    write(next: number) {
      value = next
    },
    /** The commit: re-anchor, then release. */
    set(timeUs: number, atMs: number) {
      anchor = { projectUs: timeUs, atMs, rate: 1, playing: false }
      value = advancePlayhead(anchor, atMs, DURATION)
      held = false
    },
  }
}

describe('a scrub survives the frames that follow it', () => {
  it('is not overwritten by the frame callback while the finger is down', () => {
    const c = clock()
    c.sample(2_000_000, 0, false)
    c.frame(0)
    expect(c.value).toBe(2_000_000)

    c.hold()
    c.write(scrubTimeAt(2_000_000, -200, PPS, DURATION))
    // Sixty frames go by. Without the hold, every one of them reset the value
    // to the anchor, and the track appeared not to move at all.
    for (let i = 0; i < 60; i += 1) c.frame(i * 16)
    expect(c.value).toBe(7_000_000)
  })

  it('is not undone by a sample from a player that has not seeked yet', () => {
    const c = clock()
    c.sample(2_000_000, 0, false)
    c.hold()
    c.write(7_000_000)
    // The poll fires mid-drag. The player still reports where it was.
    c.sample(2_000_000, 100, false)
    c.frame(116)
    expect(c.value).toBe(7_000_000)
  })

  it('holds its committed value across later frames', () => {
    const c = clock()
    c.hold()
    c.write(7_000_000)
    c.set(7_000_000, 1000)
    expect(c.held).toBe(false)
    for (let i = 0; i < 60; i += 1) c.frame(1000 + i * 16)
    // A paused anchor never advances, so the committed value simply stays.
    expect(c.value).toBe(7_000_000)
  })

  it('releases ownership only after the anchor agrees', () => {
    // Order matters: clearing the flag first leaves one frame able to render
    // from the pre-scrub anchor, which is a visible flick backwards.
    const c = clock()
    c.sample(2_000_000, 0, false)
    c.hold()
    c.write(7_000_000)
    c.set(7_000_000, 1000)
    c.frame(1016)
    expect(c.value).toBe(7_000_000)
  })
})

describe('one value reaches all three consumers', () => {
  it('gives the store exactly the number the drag ended on', () => {
    const store = createVideoStore(
      createVideoProject({
        clips: [
          createVideoClip('video', { kind: 'uri', uri: 'file:///a.mp4' }, { duration: 8_000_000 }),
          createVideoClip('video', { kind: 'uri', uri: 'file:///b.mp4' }, { duration: 12_000_000 }),
        ],
      }),
    )
    const c = clock()
    const seekPlayer = vi.fn()

    c.sample(DURATION, 0, false)
    c.frame(0)
    c.hold()
    // From the end, back into clip 2.
    const canonical = scrubTimeAt(DURATION, 200, PPS, DURATION)
    c.write(canonical)

    // The commit, in the order `endScrub` performs it.
    const target = clampMicros(
      Math.round(canonical),
      0,
      projectDuration(store.getState().project),
    )
    store.seek(target)
    seekPlayer(target)
    c.set(target, 1000)

    expect(target).toBe(15_000_000)
    expect(store.getState().playheadUs).toBe(target)
    expect(seekPlayer).toHaveBeenCalledTimes(1)
    expect(seekPlayer).toHaveBeenCalledWith(target)
    expect(c.value).toBe(target)
  })

  it('commits to the store once, not once per finger sample', () => {
    const store = createVideoStore(
      createVideoProject({
        clips: [
          createVideoClip('video', { kind: 'uri', uri: 'file:///a.mp4' }, { duration: 20_000_000 }),
        ],
      }),
    )
    const seen: number[] = []
    store.subscribe(() => seen.push(store.getState().playheadUs))

    const c = clock()
    c.hold()
    // Forty updates during the drag write the shared value and nothing else.
    for (let i = 1; i <= 40; i += 1) c.write(scrubTimeAt(0, -i * 4, PPS, DURATION))
    expect(seen).toHaveLength(0)

    store.seek(c.value)
    c.set(c.value, 1000)
    expect(seen).toEqual([4_000_000])
  })

  it('does not record history: the playhead is not an edit', () => {
    const store = createVideoStore(
      createVideoProject({
        clips: [
          createVideoClip('video', { kind: 'uri', uri: 'file:///a.mp4' }, { duration: 20_000_000 }),
        ],
      }),
    )
    store.seek(9_000_000)
    expect(store.getState().canUndo).toBe(false)
  })

  it('lands within a frame of the player once it has seeked', () => {
    // The acceptance condition. The player reports the seeked position on its
    // next poll; the line is already there, so they agree to the microsecond —
    // and the tolerance exists only for a seek that landed on a keyframe.
    const c = clock()
    c.hold()
    c.write(15_000_000)
    c.set(15_000_000, 1000)
    c.sample(14_970_000, 1100, false) // player rounded to the nearest frame
    c.frame(1116)
    expect(Math.abs(c.value - 14_970_000)).toBeLessThanOrEqual(41_667)
  })
})
