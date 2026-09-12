import {
  clampMicros,
  createVideoClip,
  createVideoProject,
  createVideoStore,
  projectDuration,
} from '@pictor-sdk/video-core'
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

/**
 * A drag samples one origin and adds a delta to it — every time, including the
 * second time.
 *
 * The reported failure: scrub 0 → 4 s, lift, then drag another 2 s, and the
 * playhead finishes at 2 s. Two seconds is the second delta on its own, which is
 * what a baseline of zero produces: the second gesture measured from where the
 * *first* one started rather than from where the playhead now is.
 *
 * So the origin is read at activation from the shared value that renders the
 * line, and the store is proven to hold the committed value before the next
 * gesture may begin.
 */

/** One whole gesture: activate, drag, release, commit. */
function drag(
  c: ReturnType<typeof clock>,
  store: ReturnType<typeof createVideoStore>,
  pixels: number,
) {
  // Activation. Pan reports total travel including the slop already crossed, so
  // the origin captures both the playhead and that travel.
  const originUs = c.value
  const originTranslation = 8 // the slop
  c.hold()

  let last = originUs
  for (let step = 1; step <= 10; step += 1) {
    const translation = originTranslation + (pixels * step) / 10
    last = scrubTimeAt(originUs, translation - originTranslation, PPS, DURATION)
    c.write(last)
  }

  const target = clampMicros(last, 0, projectDuration(store.getState().project))
  store.seek(target)
  c.set(target, 1000)
  return target
}

function twoClipStore() {
  return createVideoStore(
    createVideoProject({
      clips: [
        createVideoClip('video', { kind: 'uri', uri: 'file:///a.mp4' }, { duration: 8_000_000 }),
        createVideoClip('video', { kind: 'uri', uri: 'file:///b.mp4' }, { duration: 12_000_000 }),
      ],
    }),
  )
}

describe('consecutive gestures accumulate', () => {
  it('0 → 4 s, then another 2 s, finishes at 6 s', () => {
    const store = twoClipStore()
    const c = clock()

    // Dragging left moves time forward: -160 px at 40 px/s is +4 s.
    expect(drag(c, store, -160)).toBe(4_000_000)
    // Proven before the next gesture begins, which is the point of the check.
    expect(store.getState().playheadUs).toBe(4_000_000)
    expect(c.value).toBe(4_000_000)

    expect(drag(c, store, -80)).toBe(6_000_000)
    expect(store.getState().playheadUs).toBe(6_000_000)
    // Not 2 s, which is what measuring the second drag from zero would give.
    expect(store.getState().playheadUs).not.toBe(2_000_000)
  })

  it('runs backwards the same way: 10 s → 6 s, then → 3 s', () => {
    const store = twoClipStore()
    const c = clock()
    c.hold()
    c.write(10_000_000)
    c.set(10_000_000, 0)
    store.seek(10_000_000)

    expect(drag(c, store, 160)).toBe(6_000_000)
    expect(store.getState().playheadUs).toBe(6_000_000)

    expect(drag(c, store, 120)).toBe(3_000_000)
    expect(store.getState().playheadUs).toBe(3_000_000)
  })

  it('crosses the seam in both directions across three gestures', () => {
    // Clip 1 is 0–8 s, clip 2 is 8–20 s. Each drag starts where the last ended,
    // so a seam is nothing special — which is exactly what has to be true.
    const store = twoClipStore()
    const c = clock()

    expect(drag(c, store, -240)).toBe(6_000_000) // inside clip 1
    expect(drag(c, store, -160)).toBe(10_000_000) // over the seam into clip 2
    expect(drag(c, store, 120)).toBe(7_000_000) // back over it into clip 1
    expect(store.getState().playheadUs).toBe(7_000_000)
  })

  it('starting a drag on the seam itself accumulates from the seam', () => {
    const store = twoClipStore()
    const c = clock()
    c.hold()
    c.write(8_000_000)
    c.set(8_000_000, 0)
    store.seek(8_000_000)

    expect(drag(c, store, -40)).toBe(9_000_000)
    expect(drag(c, store, 80)).toBe(7_000_000)
  })

  it('does not double-count the slop already travelled', () => {
    // Pan reports total travel, including the eight dp crossed before it
    // activated. Subtracting the origin's translation is what makes the first
    // update a no-op; measuring from zero would move a fifth of a second that
    // nobody dragged.
    const origin = 5_000_000
    expect(scrubTimeAt(origin, 8 - 8, PPS, DURATION)).toBe(origin)
    expect(scrubTimeAt(origin, 8, PPS, DURATION)).toBe(origin - 200_000)
  })

  it('ten drags in a row land where ten drags should', () => {
    // Accumulated rounding is the other way this fails, quietly: applying each
    // update to the previous *result* rather than to the origin drifts.
    const store = twoClipStore()
    const c = clock()
    for (let i = 0; i < 10; i += 1) drag(c, store, -40)
    expect(store.getState().playheadUs).toBe(10_000_000)
  })
})
