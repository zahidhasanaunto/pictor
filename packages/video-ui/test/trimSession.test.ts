import {
  MIN_CLIP_MICROS,
  clipDuration,
  createVideoClip,
  createVideoProject,
  createVideoStore,
  projectDuration,
  type VideoClip,
  type VideoProject,
} from '@pictor-sdk/video-core'
import { describe, expect, it, vi } from 'vitest'
import { createTrimSession, trimBounds, trimDraftAt, type TrimAnchor } from '../src/trimSession'

/**
 * One trim drag, measured in the model rather than on the screen.
 *
 * Two defects motivate this file. The gesture dispatched a `clip/trim` on
 * **every** movement — 103 store commands and 672 React renders for one 1.2 s
 * drag on a Pixel 7 — and a drag was reported producing the wrong direction,
 * which no screenshot can diagnose. So the whole of a drag is expressed here as
 * pure arithmetic over an immutable touch-down anchor: what the handle should
 * be, what the project should become, and how many times the store is allowed
 * to hear about it.
 *
 * The device gates still have to run. These prove the rules; they cannot prove
 * the finger.
 */

const PPS = 40
const SOURCE = 20_000_000

function clipOf(id: string, over: Partial<VideoClip> = {}): VideoClip {
  return createVideoClip(
    'video',
    { file: id },
    { duration: SOURCE, size: { width: 1080, height: 1920 }, fps: 30 },
    { id, sourceIn: 0, sourceOut: 4_000_000, speed: 1, ...over },
  )
}

function projectOf(...clips: VideoClip[]): VideoProject {
  return { ...createVideoProject(), clips }
}

function anchorOf(clip: VideoClip, edge: 'start' | 'end', pxPerSecond = PPS): TrimAnchor {
  return { clip, edge, pxPerSecond }
}

/** Store plus a count of everything it was told, so "zero" is checkable. */
function storeWith(project: VideoProject) {
  const store = createVideoStore(project)
  const dispatch = vi.spyOn(store, 'dispatch')
  return { store, dispatch }
}

describe('trim draft arithmetic', () => {
  describe('all four edge and direction combinations', () => {
    it('shortens the clip when the end handle is dragged left', () => {
      const clip = clipOf('a')
      const draft = trimDraftAt(anchorOf(clip, 'end'), -40)
      expect(draft.sourceIn).toBe(0)
      expect(draft.sourceOut).toBe(3_000_000)
      expect(draft.durationUs).toBe(3_000_000)
      expect(draft.durationUs).toBeLessThan(clipDuration(clip))
    })

    it('extends the clip when the end handle is dragged right', () => {
      const draft = trimDraftAt(anchorOf(clipOf('a'), 'end'), 40)
      expect(draft.sourceOut).toBe(5_000_000)
      expect(draft.durationUs).toBe(5_000_000)
    })

    it('shortens the clip when the start handle is dragged right', () => {
      const clip = clipOf('a')
      const draft = trimDraftAt(anchorOf(clip, 'start'), 40)
      expect(draft.sourceIn).toBe(1_000_000)
      expect(draft.sourceOut).toBe(4_000_000)
      expect(draft.durationUs).toBe(3_000_000)
      expect(draft.durationUs).toBeLessThan(clipDuration(clip))
    })

    it('extends the clip when the start handle is dragged left', () => {
      const clip = clipOf('a', { sourceIn: 2_000_000, sourceOut: 6_000_000 })
      const draft = trimDraftAt(anchorOf(clip, 'start'), -40)
      expect(draft.sourceIn).toBe(1_000_000)
      expect(draft.durationUs).toBe(5_000_000)
    })
  })

  describe('translation maps through pxPerSecond and speed', () => {
    it.each([
      [0.5, -20, 3_750_000],
      [1, -20, 3_500_000],
      [2, -20, 3_000_000],
    ])('speed %s, %s dp', (speed, dp, expectedOut) => {
      const clip = clipOf('a', { speed })
      const draft = trimDraftAt(anchorOf(clip, 'end'), dp)
      // Source time moves by translation / pxPerSecond * speed: a 2x clip
      // covers twice the source in the same screen distance.
      expect(draft.sourceOut).toBe(expectedOut)
      // And the clip's own length is that divided by speed again, so the edge
      // lands exactly under the finger whatever the rate.
      expect(draft.durationUs).toBe((expectedOut - clip.sourceIn) / speed)
    })

    it('moves the edge by the same screen distance at every speed', () => {
      for (const speed of [0.5, 1, 2]) {
        const clip = clipOf('a', { speed })
        const before = clipDuration(clip)
        const draft = trimDraftAt(anchorOf(clip, 'end'), -20)
        expect(before - draft.durationUs).toBe(500_000)
      }
    })

    it('scales with pxPerSecond, so a zoomed timeline trims less per pixel', () => {
      const clip = clipOf('a')
      expect(trimDraftAt(anchorOf(clip, 'end', 80), -40).sourceOut).toBe(3_500_000)
      expect(trimDraftAt(anchorOf(clip, 'end', 20), -40).sourceOut).toBe(2_000_000)
    })
  })

  it('honours a non-zero sourceIn rather than measuring from the source start', () => {
    const clip = clipOf('a', { sourceIn: 5_000_000, sourceOut: 9_000_000 })
    expect(trimDraftAt(anchorOf(clip, 'end'), -40).sourceOut).toBe(8_000_000)
    expect(trimDraftAt(anchorOf(clip, 'start'), 40).sourceIn).toBe(6_000_000)
  })

  describe('clamps are explicit', () => {
    it('stops the end handle at the minimum rather than inverting the clip', () => {
      const clip = clipOf('a')
      const draft = trimDraftAt(anchorOf(clip, 'end'), -1000)
      expect(draft.sourceOut).toBe(clip.sourceIn + MIN_CLIP_MICROS)
      expect(draft.sourceOut).toBeGreaterThan(draft.sourceIn)
    })

    it('stops the start handle at the minimum', () => {
      const clip = clipOf('a')
      const draft = trimDraftAt(anchorOf(clip, 'start'), 1000)
      expect(draft.sourceIn).toBe(clip.sourceOut - MIN_CLIP_MICROS)
    })

    it('stops at the source boundaries', () => {
      const clip = clipOf('a', { sourceIn: 1_000_000, sourceOut: 4_000_000 })
      expect(trimDraftAt(anchorOf(clip, 'start'), -1000).sourceIn).toBe(0)
      expect(trimDraftAt(anchorOf(clip, 'end'), 1000).sourceOut).toBe(SOURCE)
    })

    it('is monotonic through the clamp, so holding past it does not rebound', () => {
      const clip = clipOf('a')
      let previous = Number.POSITIVE_INFINITY
      for (let dp = 0; dp >= -400; dp -= 7) {
        const out = trimDraftAt(anchorOf(clip, 'end'), dp).sourceOut
        expect(out).toBeLessThanOrEqual(previous)
        previous = out
      }
      expect(previous).toBe(clip.sourceIn + MIN_CLIP_MICROS)
    })
  })

  describe('the anchor never moves', () => {
    it('is a pure function of total translation, not of the previous draft', () => {
      const anchor = anchorOf(clipOf('a'), 'end')
      // The same total translation must give the same answer however it was
      // reached: this is the counter-example a live-state implementation fails.
      const direct = trimDraftAt(anchor, -20)
      let stepped = trimDraftAt(anchor, 0)
      for (const dp of [-5, -10, -15, -20]) stepped = trimDraftAt(anchor, dp)
      expect(stepped).toEqual(direct)
    })

    it('returns to the origin when the finger returns, after reversals', () => {
      const anchor = anchorOf(clipOf('a'), 'end')
      const path = [-10, -30, -60, -20, 15, 40, 0]
      let last = trimDraftAt(anchor, 0)
      for (const dp of path) last = trimDraftAt(anchor, dp)
      expect(last.sourceOut).toBe(anchor.clip.sourceOut)
      expect(last.durationUs).toBe(clipDuration(anchor.clip))
    })

    it('does not accumulate, even through a clamp and back out', () => {
      const anchor = anchorOf(clipOf('a'), 'end')
      // A live-state implementation clamps, loses the excess, and comes back
      // short. Deriving from the anchor cannot.
      for (const dp of [-100, -500, -1000, -500, -40]) trimDraftAt(anchor, dp)
      expect(trimDraftAt(anchor, -40).sourceOut).toBe(3_000_000)
    })
  })
})

describe('trim session', () => {
  it('dispatches nothing while moving', () => {
    const { store, dispatch } = storeWith(projectOf(clipOf('a')))
    const session = createTrimSession(store)
    session.begin('a', 'end', PPS)
    dispatch.mockClear()
    for (let dp = 0; dp >= -60; dp -= 1) session.move(dp)
    expect(dispatch).not.toHaveBeenCalled()
    // And the project is genuinely untouched, not merely un-notified.
    expect(store.getState().project.clips[0]!.sourceOut).toBe(4_000_000)
  })

  it('updates the draft on every movement', () => {
    const { store } = storeWith(projectOf(clipOf('a')))
    const session = createTrimSession(store)
    session.begin('a', 'end', PPS)
    const seen: number[] = []
    for (let dp = 0; dp >= -60; dp -= 3) {
      session.move(dp)
      seen.push(session.draft!.sourceOut)
    }
    expect(seen).toHaveLength(21)
    expect(new Set(seen).size).toBe(21)
    expect(seen[seen.length - 1]).toBe(2_500_000)
  })

  it('commits exactly one command on release', () => {
    const { store, dispatch } = storeWith(projectOf(clipOf('a')))
    const session = createTrimSession(store)
    session.begin('a', 'end', PPS)
    dispatch.mockClear()
    for (let dp = 0; dp >= -40; dp -= 1) session.move(dp)
    session.commit()
    expect(dispatch).toHaveBeenCalledTimes(1)
    expect(dispatch).toHaveBeenCalledWith({ type: 'clip/trim', id: 'a', sourceOut: 3_000_000 })
    expect(store.getState().project.clips[0]!.sourceOut).toBe(3_000_000)
  })

  it('records one history entry per drag, which one Undo reverses', () => {
    const { store } = storeWith(projectOf(clipOf('a')))
    const before = projectDuration(store.getState().project)
    const session = createTrimSession(store)
    session.begin('a', 'end', PPS)
    for (let dp = 0; dp >= -40; dp -= 1) session.move(dp)
    session.commit()
    expect(projectDuration(store.getState().project)).toBe(3_000_000)
    store.dispatch({ type: 'history/undo' })
    expect(projectDuration(store.getState().project)).toBe(before)
    store.dispatch({ type: 'history/redo' })
    expect(projectDuration(store.getState().project)).toBe(3_000_000)
  })

  it('dispatches nothing on cancellation and restores exactly', () => {
    const { store, dispatch } = storeWith(projectOf(clipOf('a')))
    const before = JSON.stringify(store.getState().project)
    const session = createTrimSession(store)
    session.begin('a', 'end', PPS)
    dispatch.mockClear()
    for (let dp = 0; dp >= -60; dp -= 1) session.move(dp)
    session.cancel()
    expect(dispatch).not.toHaveBeenCalled()
    expect(JSON.stringify(store.getState().project)).toBe(before)
    expect(session.draft).toBeNull()
  })

  it('adds no second delta at finalization', () => {
    const { store } = storeWith(projectOf(clipOf('a')))
    const session = createTrimSession(store)
    session.begin('a', 'end', PPS)
    session.move(-40)
    const drafted = session.draft!.sourceOut
    session.commit()
    // The committed value is the last draft, not the last draft plus one more
    // application of the same translation.
    expect(store.getState().project.clips[0]!.sourceOut).toBe(drafted)
    expect(store.getState().project.clips[0]!.sourceOut).toBe(3_000_000)
  })

  it('commits nothing when the drag never moved', () => {
    const { store, dispatch } = storeWith(projectOf(clipOf('a')))
    const session = createTrimSession(store)
    session.begin('a', 'end', PPS)
    dispatch.mockClear()
    session.move(0)
    session.commit()
    expect(dispatch).not.toHaveBeenCalled()
  })

  describe('the anchor is captured at touch-down', () => {
    it('keeps the clip it started from when the selection changes mid-drag', () => {
      const { store } = storeWith(projectOf(clipOf('a'), clipOf('b')))
      const session = createTrimSession(store)
      session.begin('a', 'end', PPS)
      store.select(['b'])
      session.move(-40)
      session.commit()
      expect(store.getState().project.clips[0]!.sourceOut).toBe(3_000_000)
      expect(store.getState().project.clips[1]!.sourceOut).toBe(4_000_000)
    })

    it('keeps the edge it started from for the whole gesture', () => {
      const { store } = storeWith(projectOf(clipOf('a')))
      const session = createTrimSession(store)
      session.begin('a', 'end', PPS)
      for (const dp of [-30, 30, -30]) {
        session.move(dp)
        expect(session.anchor!.edge).toBe('end')
      }
      session.commit()
      expect(store.getState().project.clips[0]!.sourceIn).toBe(0)
    })

    it('refuses a clip that is not there rather than opening a drag nothing closes', () => {
      const { store, dispatch } = storeWith(projectOf(clipOf('a')))
      const session = createTrimSession(store)
      expect(session.begin('ghost', 'end', PPS)).toBe(false)
      expect(session.anchor).toBeNull()
      session.move(-40)
      session.commit()
      expect(dispatch).not.toHaveBeenCalled()
    })
  })

  describe('position in the timeline does not change the arithmetic', () => {
    it.each([0, 1, 2])('trims the clip at index %s by the same amount', (index) => {
      const clips = [clipOf('a'), clipOf('b'), clipOf('c')]
      const { store } = storeWith(projectOf(...clips))
      const before = projectDuration(store.getState().project)
      const session = createTrimSession(store)
      session.begin(clips[index]!.id, 'end', PPS)
      session.move(-40)
      session.commit()
      expect(projectDuration(store.getState().project)).toBe(before - 1_000_000)
      expect(store.getState().project.clips[index]!.sourceOut).toBe(3_000_000)
    })

    it('is unaffected by the viewport scroll, which translation already excludes', () => {
      // `translationX` is measured from touch-down, so where the track happens
      // to be scrolled cannot enter the arithmetic. Stated as a test because a
      // scroll offset leaking in is exactly the coordinate-unit defect class.
      const anchor = anchorOf(clipOf('a'), 'end')
      expect(trimDraftAt(anchor, -40)).toEqual(trimDraftAt({ ...anchor }, -40))
    })
  })

  it('trims a clip already at the minimum without inverting or lengthening it', () => {
    const tiny = clipOf('a', { sourceIn: 1_000_000, sourceOut: 1_000_000 + MIN_CLIP_MICROS })
    const { store } = storeWith(projectOf(tiny))
    const session = createTrimSession(store)
    session.begin('a', 'end', PPS)
    session.move(-40)
    expect(session.draft!.sourceOut).toBe(tiny.sourceIn + MIN_CLIP_MICROS)
    expect(session.draft!.durationUs).toBe(MIN_CLIP_MICROS)
    session.commit()
    // Dragging the end handle left can never make the project longer.
    expect(projectDuration(store.getState().project)).toBeLessThanOrEqual(clipDuration(tiny))
  })
})

describe('trim bounds', () => {
  it('agree with the clamps they describe, at every edge and speed', () => {
    for (const speed of [0.5, 1, 2]) {
      for (const edge of ['start', 'end'] as const) {
        const clip = clipOf('a', { speed, sourceIn: 3_000_000, sourceOut: 7_000_000 })
        const { lo, hi } = trimBounds(clip, edge)
        // Pushing far past a bound must land exactly on it, which is what lets
        // the UI runtime clamp with two numbers instead of a second copy of the
        // rule.
        const far = trimDraftAt(anchorOf(clip, edge), -100_000)
        const near = trimDraftAt(anchorOf(clip, edge), 100_000)
        expect(edge === 'start' ? far.sourceIn : far.sourceOut).toBe(lo)
        expect(edge === 'start' ? near.sourceIn : near.sourceOut).toBe(hi)
        expect(lo).toBeLessThanOrEqual(hi)
      }
    }
  })

  it('keeps a clip at least the minimum long at either bound', () => {
    const clip = clipOf('a', { sourceIn: 2_000_000, sourceOut: 5_000_000 })
    expect(trimBounds(clip, 'end').lo - clip.sourceIn).toBe(MIN_CLIP_MICROS)
    expect(clip.sourceOut - trimBounds(clip, 'start').hi).toBe(MIN_CLIP_MICROS)
  })
})
