import {
  centeredClipRect,
  createVideoClip,
  createVideoProject,
  layout as layoutClips,
  type TimelineViewport,
} from '@pictor-sdk/video-core'
import { describe, expect, it } from 'vitest'
import {
  TRIM_HANDLE_WIDTH,
  trimHandleContentX,
  type DrawnHandle,
} from '../src/VideoCenteredTimeline'
import { decideGesture, trackTranslateX, type HandleAnchor } from '../src/useTimelineGestures'

/**
 * Publication → render → arena activation, through one array.
 *
 * A unit test over `trimHandleContentX` proves the offset. It cannot prove there
 * is only one of it at runtime: the renderer painted from a local array and
 * published a *copy* into a shared value from an effect, so the arena classified
 * against last frame's rects while the handles on screen were this frame's. Equal
 * numbers most of the time, different exactly when something moved — which is
 * when a finger is down.
 *
 * So the invariant here is identity, not equality:
 *
 *     drawnHandle === arenaHandle
 *     drawn.left  === arena.left
 *     drawn.right === arena.right
 *
 * Two rects holding the same numbers are not evidence of a shared source. The
 * same object is.
 */

const WIDTH = 400
const PX_PER_SECOND = 40

/**
 * A render of the timeline, reduced to what publication depends on.
 *
 * Builds the handle rects exactly as `VideoCenteredTimeline` does — the same
 * `centeredClipRect`, the same `trimHandleContentX` — stamps a sequence, and
 * hands over **the array itself**.
 */
function renderTimeline(state: {
  shared: { value: HandleAnchor[] }
  seq: { current: number }
  lastSignature: { current: string }
  selection: string[]
  playheadUs: number
  project: ReturnType<typeof createVideoProject>
}) {
  const view: TimelineViewport = {
    pxPerSecond: PX_PER_SECOND,
    widthPx: WIDTH,
    scrollPx: 0,
  }
  const drawn: DrawnHandle[] = []
  const painted: { edge: 'start' | 'end'; screenLeft: number; probeCentre: number }[] = []
  const shift = trackTranslateX(state.playheadUs, PX_PER_SECOND)

  for (const placement of layoutClips(state.project)) {
    if (!state.selection.includes(placement.clip.id)) continue
    const rect = centeredClipRect(placement, view)
    for (const edge of ['start', 'end'] as const) {
      const placed = trimHandleContentX(rect, edge)
      const entry: DrawnHandle = {
        clipId: placement.clip.id,
        edge,
        contentX: placed.contentX,
        width: placed.width,
        seq: 0,
      }
      drawn.push(entry)
      // What the handle view and the magenta line are positioned at. Both live
      // inside the translated track, so the shift applies to the container.
      painted.push({
        edge,
        screenLeft: placed.contentX - shift,
        probeCentre: placed.contentX + placed.width / 2 - shift,
      })
    }
  }

  // Published from this render, by reference, after the array is filled.
  const signature = drawn.map((h) => `${h.clipId}${h.edge}${h.contentX}`).join('|')
  if (signature !== state.lastSignature.current) {
    state.lastSignature.current = signature
    state.seq.current += 1
    for (const handle of drawn) handle.seq = state.seq.current
    state.shared.value = drawn
  }
  return { drawn, painted, shift }
}

function scenario() {
  const project = createVideoProject({
    clips: [
      createVideoClip('video', { kind: 'uri', uri: 'file:///1.mp4' }, { duration: 7_000_000 }),
      createVideoClip('video', { kind: 'uri', uri: 'file:///2.mp4' }, { duration: 9_000_000 }),
    ],
  })
  return {
    project,
    shared: { value: [] as HandleAnchor[] },
    seq: { current: 0 },
    lastSignature: { current: '' },
  }
}

/** What the arena does at activation: read the shared array and classify. */
function activate(shared: { value: HandleAnchor[] }, x: number, playheadUs: number) {
  return decideGesture({
    x,
    widthPx: WIDTH,
    pxPerSecond: PX_PER_SECOND,
    playheadUs,
    handles: shared.value,
  })
}

describe('after a selection', () => {
  it('hands the arena the objects the renderer painted from', () => {
    const s = scenario()
    const clip = s.project.clips[1]!
    const { drawn } = renderTimeline({ ...s, selection: [clip.id], playheadUs: 0 })

    expect(drawn).toHaveLength(2)
    for (let i = 0; i < drawn.length; i += 1) {
      // Identity, not equality. A copy would satisfy every coordinate assertion
      // below and still be a second array.
      expect(s.shared.value[i]).toBe(drawn[i])
      expect(s.shared.value[i]!.contentX).toBe(drawn[i]!.contentX)
      expect(s.shared.value[i]!.width).toBe(drawn[i]!.width)
      expect(s.shared.value[i]!.seq).toBe(drawn[i]!.seq)
    }
  })

  it('classifies the painted centre of each handle as that edge', () => {
    const s = scenario()
    const clip = s.project.clips[1]!
    const { painted } = renderTimeline({ ...s, selection: [clip.id], playheadUs: 0 })

    for (const handle of painted) {
      const decision = activate(s.shared, handle.probeCentre, 0)
      expect(decision.mode).toBe('trim')
      expect(decision.handle?.edge).toBe(handle.edge)
    }
  })

  it('publishes nothing before a selection', () => {
    const s = scenario()
    renderTimeline({ ...s, selection: [], playheadUs: 0 })
    expect(s.shared.value).toEqual([])
    expect(activate(s.shared, 200, 0).mode).toBe('scrub')
  })
})

describe('at a non-zero playhead', () => {
  it('keeps the magenta centre inside the arena interval', () => {
    const s = scenario()
    const clip = s.project.clips[1]!
    const playheadUs = 4_300_000
    const { painted, shift } = renderTimeline({
      ...s,
      selection: [clip.id],
      playheadUs,
    })
    expect(shift).toBeGreaterThan(0)

    for (const handle of painted) {
      const entry = s.shared.value.find((h) => h.edge === handle.edge)!
      const arenaLeft = entry.contentX - shift
      const arenaRight = arenaLeft + entry.width
      // The device acceptance, as an assertion: the line the eye sees falls
      // inside the interval the arena will accept.
      expect(handle.probeCentre).toBeGreaterThan(arenaLeft)
      expect(handle.probeCentre).toBeLessThan(arenaRight)
      expect(arenaLeft).toBe(handle.screenLeft)
    }
  })

  it('trims from the painted centre and scrubs just inside the clip', () => {
    const s = scenario()
    const clip = s.project.clips[1]!
    const playheadUs = 4_300_000
    const { painted } = renderTimeline({ ...s, selection: [clip.id], playheadUs })

    for (const handle of painted) {
      expect(activate(s.shared, handle.probeCentre, playheadUs).handle?.edge).toBe(handle.edge)
    }

    // One dp inside the clip from each edge: the body, not a handle.
    const start = s.shared.value.find((h) => h.edge === 'start')!
    const end = s.shared.value.find((h) => h.edge === 'end')!
    const shift = trackTranslateX(playheadUs, PX_PER_SECOND)
    const clipLeft = start.contentX + start.width - shift
    const clipRight = end.contentX - shift
    expect(activate(s.shared, clipLeft + 1, playheadUs).mode).toBe('scrub')
    expect(activate(s.shared, clipRight - 1, playheadUs).mode).toBe('scrub')
  })
})

describe('after a scrub moves the track', () => {
  it('does not republish, because content coordinates do not move', () => {
    // The scroll is a transform on the container. Republishing on every
    // playhead tick would be churn, and a `seq` that changed every frame would
    // make identity useless as a signal.
    const s = scenario()
    const clip = s.project.clips[1]!
    renderTimeline({ ...s, selection: [clip.id], playheadUs: 0 })
    const first = s.shared.value
    const firstSeq = s.seq.current

    renderTimeline({ ...s, selection: [clip.id], playheadUs: 4_300_000 })
    expect(s.shared.value).toBe(first)
    expect(s.seq.current).toBe(firstSeq)
  })

  it('still classifies correctly, because both sides apply the same shift', () => {
    const s = scenario()
    const clip = s.project.clips[1]!
    renderTimeline({ ...s, selection: [clip.id], playheadUs: 0 })

    for (const playheadUs of [1_000_000, 4_300_000, 6_999_999, 12_000_000]) {
      const { painted } = renderTimeline({ ...s, selection: [clip.id], playheadUs })
      for (const handle of painted) {
        const decision = activate(s.shared, handle.probeCentre, playheadUs)
        expect(decision.mode).toBe('trim')
        expect(decision.handle?.edge).toBe(handle.edge)
      }
    }
  })

  it('republishes when the selection changes, with a new sequence', () => {
    const s = scenario()
    const first = s.project.clips[0]!
    const second = s.project.clips[1]!

    renderTimeline({ ...s, selection: [first.id], playheadUs: 0 })
    const firstArray = s.shared.value
    expect(s.seq.current).toBe(1)

    renderTimeline({ ...s, selection: [second.id], playheadUs: 0 })
    expect(s.shared.value).not.toBe(firstArray)
    expect(s.seq.current).toBe(2)
    expect(s.shared.value[0]!.seq).toBe(2)
    expect(s.shared.value[0]!.clipId).toBe(second.id)
  })
})

describe('the copy boundary this replaced', () => {
  it('would classify against last frame’s rects', () => {
    // An effect publishes after paint. Reproduced: the arena holds the previous
    // publication while the screen shows the current one, so a touch on a handle
    // that just moved lands on where it used to be.
    const s = scenario()
    const first = s.project.clips[0]!
    const second = s.project.clips[1]!

    renderTimeline({ ...s, selection: [first.id], playheadUs: 0 })
    const stale = s.shared.value

    // The selection changes and the screen repaints; the effect has not run.
    const repaint = renderTimeline({ ...s, selection: [second.id], playheadUs: 0 })

    const painted = repaint.painted.find((h) => h.edge === 'start')!
    // Against the fresh array the painted centre trims.
    expect(activate(s.shared, painted.probeCentre, 0).handle?.edge).toBe('start')
    // Against the stale one it does not, and nothing about the numbers says so.
    expect(
      decideGesture({
        x: painted.probeCentre,
        widthPx: WIDTH,
        pxPerSecond: PX_PER_SECOND,
        playheadUs: 0,
        handles: stale,
      }).mode,
    ).toBe('scrub')
  })
})

describe('the handle width is the one the renderer used', () => {
  it('matches the exported constant on both sides', () => {
    const s = scenario()
    const clip = s.project.clips[1]!
    renderTimeline({ ...s, selection: [clip.id], playheadUs: 0 })
    for (const handle of s.shared.value) {
      expect(handle.width).toBe(TRIM_HANDLE_WIDTH)
    }
  })
})
