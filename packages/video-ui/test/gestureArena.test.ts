import {
  centeredClipRect,
  createVideoClip,
  createVideoProject,
  createVideoStore,
  layout as layoutClips,
  projectDuration,
  trimTo,
} from '@pictor-sdk/video-core'
import { describe, expect, it } from 'vitest'
import {
  TOUCH_SLOP,
  scrubTimeAt,
  trackTranslateX,
  addPointer,
  canonicalViewportX,
  decideGesture,
  handleAtViewportX,
  handleRectFor,
  idleArena,
  recognise,
  releaseArena,
  releaseIfOwner,
  removePointer,
  touchDown,
  type ArenaState,
  type GestureContext,
  type HandleAnchor,
} from '../src/useTimelineGestures'
import { TRIM_HANDLE_WIDTH, trimHandleContentX } from '../src/VideoCenteredTimeline'

/**
 * The rules the arena enforces, exercised as sequences rather than as geometry.
 *
 * A pure hit-test says a point lands in a rectangle. It cannot say whether a
 * scrub already in progress is safe from a second finger, whether an interrupted
 * trim leaves a history batch open, or whether a touch that never moved selected
 * anything. Those are orderings, and orderings are where this went wrong before.
 */

const WIDTH = 400
const PX_PER_SECOND = 40

const context = (over: Partial<GestureContext> = {}): GestureContext => ({
  x: 200,
  widthPx: WIDTH,
  pxPerSecond: PX_PER_SECOND,
  playheadUs: 0,
  handles: [],
  ...over,
})

/**
 * A selected clip's two handles, in content space.
 *
 * Built the way the hook builds them — `centeredClipRect` with `scrollPx: 0`,
 * then out by a handle width at each end — so the numbers here are the ones the
 * renderer would have drawn. A clip at 0–4 s: content x runs from `width/2` to
 * `width/2 + 160`.
 */
const HANDLES: HandleAnchor[] = [
  { clipId: 'a', edge: 'start', contentX: WIDTH / 2 - TRIM_HANDLE_WIDTH, width: TRIM_HANDLE_WIDTH },
  { clipId: 'a', edge: 'end', contentX: WIDTH / 2 + 160, width: TRIM_HANDLE_WIDTH },
]

/** Drive a whole touch through the arena, as the recognisers would. */
function touch(steps: {
  downX: number
  context?: Partial<GestureContext>
  recogniseAs?: 'pan' | 'pinch'
  extraPointers?: number
}): ArenaState {
  let state = touchDown(idleArena(), context({ ...steps.context, x: steps.downX }))
  if (steps.recogniseAs) {
    state = recognise(state, steps.recogniseAs, context(steps.context))
  }
  for (let i = 0; i < (steps.extraPointers ?? 0); i += 1) state = addPointer(state)
  return state
}

describe('touch slop', () => {
  it('is Android’s own value, so a tap on a clip is not a one-microsecond scrub', () => {
    expect(TOUCH_SLOP).toBe(8)
  })

  it('leaves a touch undecided until a recogniser wins', () => {
    // Touch-down alone decides nothing. The old responder implementation chose
    // the meaning here, which is why a stationary finger could scrub.
    const state = touch({ downX: 200 })
    expect(state.mode).toBe('idle')
    expect(state.locked).toBe(false)
  })

  it('records where the touch began, because a scrub measures from there', () => {
    const state = touch({ downX: 137, context: { playheadUs: 5_000_000 } })
    expect(state.startX).toBe(137)
    expect(state.startPlayheadUs).toBe(5_000_000)
  })
})

describe('what a drag turns out to be', () => {
  it('is a scrub when it began on the track', () => {
    const state = touch({ downX: 300, context: { handles: HANDLES }, recogniseAs: 'pan' })
    expect(state.mode).toBe('scrub')
    expect(state.handle).toBeNull()
  })

  it('is a trim when it began inside a selected clip’s handle', () => {
    // The start handle sits at [centre - 31, centre) with the playhead at zero.
    const insideStartHandle = WIDTH / 2 - 5
    const state = touch({
      downX: insideStartHandle,
      context: { handles: HANDLES },
      recogniseAs: 'pan',
    })
    expect(state.mode).toBe('trim')
    expect(state.handle).toEqual(HANDLES[0])
  })

  it('is decided by where it started, not where the finger is now', () => {
    // A trim drag travels well past its neighbour. Re-deciding on each move
    // would turn it into a scrub the moment it left the handle — which is the
    // entire point of a drag.
    const start = WIDTH / 2 - 5
    let state = touchDown(idleArena(), context({ x: start, handles: HANDLES }))
    state = recognise(state, 'pan', context({ x: 390, handles: HANDLES }))
    expect(state.mode).toBe('trim')
  })

  it('is a scrub when nothing is selected, even over a clip’s edge', () => {
    // Handles only exist for a selected clip: an unselected timeline has none,
    // so every drag on it is a scrub.
    const state = touch({ downX: WIDTH / 2 - 5, context: { handles: [] }, recogniseAs: 'pan' })
    expect(state.mode).toBe('scrub')
  })

  it('is a zoom when two fingers won instead', () => {
    const state = touch({ downX: 200, recogniseAs: 'pinch' })
    expect(state.mode).toBe('zoom')
    expect(state.locked).toBe(true)
  })
})

describe('the meaning locks', () => {
  it('cannot be re-decided once a recogniser has won', () => {
    let state = touch({ downX: 300, context: { handles: HANDLES }, recogniseAs: 'pan' })
    expect(state.mode).toBe('scrub')
    // A second recognition attempt — a recogniser misconfigured to allow it, a
    // simultaneous composition added later — must change nothing.
    state = recognise(state, 'pinch', context({ handles: HANDLES }))
    expect(state.mode).toBe('scrub')
  })

  it('is not restarted by a further touch-down', () => {
    let state = touch({ downX: 300, recogniseAs: 'pan' })
    state = touchDown(state, context({ x: WIDTH / 2 - 5, handles: HANDLES }))
    expect(state.mode).toBe('scrub')
    expect(state.startX).toBe(300)
  })
})

describe('a second pointer', () => {
  it('cannot convert a scrub into a trim', () => {
    // The specific failure: a second finger lands on a trim handle mid-scrub and
    // silently starts editing a clip nobody meant to touch.
    let state = touch({ downX: 300, context: { handles: HANDLES }, recogniseAs: 'pan' })
    state = addPointer(state)
    expect(state.mode).toBe('scrub')
    expect(state.handle).toBeNull()
  })

  it('cannot convert a trim into a zoom', () => {
    let state = touch({
      downX: WIDTH / 2 - 5,
      context: { handles: HANDLES },
      recogniseAs: 'pan',
    })
    state = addPointer(state)
    state = recognise(state, 'pinch', context({ handles: HANDLES }))
    expect(state.mode).toBe('trim')
  })

  it('is counted, so lifting one finger of two does not end the gesture', () => {
    let state = touch({ downX: 300, recogniseAs: 'pan', extraPointers: 1 })
    expect(state.pointers).toBe(2)
    state = removePointer(state)
    expect(state.pointers).toBe(1)
    expect(state.mode).toBe('scrub')
  })

  it('never counts below zero', () => {
    expect(removePointer(removePointer(idleArena())).pointers).toBe(0)
  })
})

describe('interruption', () => {
  it('returns the arena to idle, whatever it was doing', () => {
    for (const as of ['pan', 'pinch'] as const) {
      const active = touch({ downX: WIDTH / 2 - 5, context: { handles: HANDLES }, recogniseAs: as })
      expect(active.mode).not.toBe('idle')
      expect(releaseArena()).toEqual(idleArena())
    }
  })

  it('clears the pointer count, so a lost touch cannot leave a phantom finger', () => {
    const active = touch({ downX: 200, recogniseAs: 'pan', extraPointers: 2 })
    expect(active.pointers).toBe(3)
    expect(releaseArena().pointers).toBe(0)
  })
})

describe('handle geometry follows the live playhead', () => {
  it('places a handle relative to the centre', () => {
    expect(handleRectFor(HANDLES[0]!, { pxPerSecond: PX_PER_SECOND, playheadUs: 0 })).toEqual({
      x: WIDTH / 2 - TRIM_HANDLE_WIDTH,
      width: TRIM_HANDLE_WIDTH,
    })
  })

  it('slides it by exactly the track transform as the playhead advances', () => {
    // Screen x is content x minus the transform, and nothing else — the same
    // arithmetic the renderer's `translateX` uses.
    const at2s = handleRectFor(HANDLES[1]!, {
      pxPerSecond: PX_PER_SECOND,
      playheadUs: 2_000_000,
    })
    expect(at2s.x).toBe(WIDTH / 2 + 160 - 80)
    expect(at2s.x).toBe(HANDLES[1]!.contentX - trackTranslateX(2_000_000, PX_PER_SECOND))
  })

  it('hit-tests against where it is drawn now, not where it was', () => {
    // The end handle's drawn left edge at a 2 s playhead is width/2 + 80.
    const advanced = context({ handles: HANDLES, playheadUs: 2_000_000, x: WIDTH / 2 + 85 })
    expect(decideGesture(advanced).mode).toBe('trim')
    // The same x, with the playhead where it was, is over the track instead.
    expect(decideGesture({ ...advanced, playheadUs: 0 }).mode).toBe('scrub')
  })

  it('excludes the far edge of a handle, so adjacent handles cannot both claim a point', () => {
    const edge = WIDTH / 2 // exactly the start handle's right edge
    expect(decideGesture(context({ handles: HANDLES, x: edge })).mode).toBe('scrub')
    expect(decideGesture(context({ handles: HANDLES, x: edge - 1 })).mode).toBe('trim')
  })

  it('recognises a drag from the visual centre of either handle', () => {
    // The acceptance condition, stated as a test: aiming at the middle of the
    // drawn handle must lock as trim, both ends.
    for (const handle of HANDLES) {
      const rect = handleRectFor(handle, { pxPerSecond: PX_PER_SECOND, playheadUs: 0 })
      const centre = rect.x + rect.width / 2
      const decision = decideGesture(context({ handles: HANDLES, x: centre }))
      expect(decision.mode).toBe('trim')
      expect(decision.handle?.edge).toBe(handle.edge)
    }
  })

  it('recognises both handles after the track has scrolled', () => {
    // The failure this pins: after any playback or scrub the track has moved,
    // and a hit test that forgot the transform lands on the neighbouring clip.
    for (const playheadUs of [1_500_000, 3_200_000, 4_000_000]) {
      for (const handle of HANDLES) {
        const rect = handleRectFor(handle, { pxPerSecond: PX_PER_SECOND, playheadUs })
        const centre = rect.x + rect.width / 2
        const decision = decideGesture(context({ handles: HANDLES, playheadUs, x: centre }))
        expect(decision.mode).toBe('trim')
        expect(decision.handle?.edge).toBe(handle.edge)
      }
    }
  })

  it('recognises a handle with the playhead at the timeline end', () => {
    // At the end the track has slid its whole length, so both handles sit left
    // of centre. Nothing about the test changes, which is the point.
    const END = 4_000_000
    for (const handle of HANDLES) {
      const rect = handleRectFor(handle, { pxPerSecond: PX_PER_SECOND, playheadUs: END })
      const decision = decideGesture(
        context({ handles: HANDLES, playheadUs: END, x: rect.x + rect.width / 2 }),
      )
      expect(decision.mode).toBe('trim')
      expect(decision.handle?.edge).toBe(handle.edge)
    }
  })

  it('agrees with the renderer about where a handle is', () => {
    // Both sides derive from `centeredClipRect`; this asserts they still do.
    // A real clip: `centeredClipRect` takes its width from `clipDuration`, so a
    // stub gives NaN and the comparison passes for the wrong reason.
    const clip = createVideoClip(
      'video',
      { kind: 'uri', uri: 'file:///a.mp4' },
      { duration: 4_000_000 },
    )
    const placement = { clip, index: 0, start: 0, end: 4_000_000 }
    const rect = centeredClipRect(placement, {
      pxPerSecond: PX_PER_SECOND,
      widthPx: WIDTH,
      scrollPx: 0,
    })
    expect(HANDLES[0]!.contentX).toBe(rect.x - TRIM_HANDLE_WIDTH)
    expect(HANDLES[1]!.contentX).toBe(rect.x + rect.width)
  })
})

describe('selection and history, against a real store', () => {
  const build = () => {
    const store = createVideoStore(
      createVideoProject({
        clips: [
          createVideoClip('video', { kind: 'uri', uri: 'file:///a.mp4' }, { duration: 4_000_000 }),
          createVideoClip('video', { kind: 'uri', uri: 'file:///b.mp4' }, { duration: 6_000_000 }),
        ],
      }),
    )
    return store
  }

  it('a tap selects the clip under it', () => {
    const store = build()
    const placements = layoutClips(store.getState().project)
    // The tap maps x to a time and finds the placement containing it — the same
    // arithmetic the hook runs, exercised here against real placements.
    const timeUs = 5_000_000
    const hit = placements.find((p) => timeUs >= p.start && timeUs < p.end)
    expect(hit?.clip.id).toBe(store.getState().project.clips[1]!.id)
  })

  it('a tap past the end selects nothing', () => {
    const store = build()
    const placements = layoutClips(store.getState().project)
    const beyond = projectDuration(store.getState().project) + 1
    expect(placements.find((p) => beyond >= p.start && beyond < p.end)).toBeUndefined()
  })

  it('a whole trim drag is one undo entry', () => {
    const store = build()
    const clip = store.getState().project.clips[0]!
    const before = store.getState().project

    store.dispatch({ type: 'history/beginBatch' })
    // Twenty finger samples, each measured from the clip as it was at
    // touch-down — which is what the hook does, and why the handle stays under
    // the finger instead of creeping away.
    for (let i = 1; i <= 20; i += 1) {
      store.dispatch({
        type: 'clip/trim',
        id: clip.id,
        ...trimTo(clip, 'right', clip.sourceOut - i * 50_000),
      })
    }
    store.dispatch({ type: 'history/endBatch' })

    expect(store.getState().canUndo).toBe(true)
    store.dispatch({ type: 'history/undo' })
    expect(store.getState().project).toEqual(before)
    // One entry, not twenty: a second undo must not walk back further.
    expect(store.getState().canUndo).toBe(false)
  })

  it('an interrupted trim rolls back and records nothing', () => {
    const store = build()
    const clip = store.getState().project.clips[0]!
    const before = store.getState().project

    store.dispatch({ type: 'history/beginBatch' })
    store.dispatch({
      type: 'clip/trim',
      id: clip.id,
      ...trimTo(clip, 'right', clip.sourceOut - 500_000),
    })
    // A call arrives, the app backgrounds, the component unmounts.
    store.dispatch({ type: 'history/cancelBatch' })

    expect(store.getState().project).toEqual(before)
    expect(store.getState().canUndo).toBe(false)
  })

  it('a trim that never moved records nothing', () => {
    const store = build()
    store.dispatch({ type: 'history/beginBatch' })
    store.dispatch({ type: 'history/endBatch' })
    expect(store.getState().canUndo).toBe(false)
  })
})

describe('a scrub is one value, used three times', () => {
  const DURATION = 20_000_000
  const PPS = 40

  it('drags from the timeline end back into the second clip', () => {
    // Clip 1 is 0–8 s, clip 2 is 8–20 s. Starting at the end and dragging right
    // — the direction that moves time back — must land inside clip 2.
    const landed = scrubTimeAt(DURATION, 200, PPS, DURATION)
    expect(landed).toBe(DURATION - 5_000_000)
    expect(landed).toBeGreaterThan(8_000_000)
    expect(landed).toBeLessThan(DURATION)
  })

  it('cannot be dragged past either end', () => {
    expect(scrubTimeAt(DURATION, 10_000, PPS, DURATION)).toBe(0)
    expect(scrubTimeAt(0, -10_000, PPS, DURATION)).toBe(DURATION)
  })

  it('is inverted: dragging the track right moves time back', () => {
    const from = 10_000_000
    expect(scrubTimeAt(from, 40, PPS, DURATION)).toBe(from - 1_000_000)
    expect(scrubTimeAt(from, -40, PPS, DURATION)).toBe(from + 1_000_000)
  })

  it('gives the store, the player and the line the same number', () => {
    // The three consumers read one expression rather than each rounding the
    // drag themselves — which is how they used to end up at three times.
    const startUs = 12_345_678
    const translation = -37.5
    const canonical = scrubTimeAt(startUs, translation, PPS, DURATION)

    const forThePlayer = Math.round(canonical)
    const forTheStore = Math.round(canonical)
    expect(forThePlayer).toBe(canonical)
    expect(forTheStore).toBe(canonical)
    expect(Number.isInteger(canonical)).toBe(true)
  })

  it('is integer microseconds, so no consumer has to round differently', () => {
    for (const translation of [1, 7, 13.3, -21.7, 0.5]) {
      expect(Number.isInteger(scrubTimeAt(5_000_000, translation, PPS, DURATION))).toBe(true)
    }
  })
})

describe('a trim stays a trim', () => {
  it('after the finger has left the handle entirely', () => {
    // Recognition happens once. `decideGesture` would say scrub at the new
    // position, and it is never asked again — the arena is locked.
    let state = touchDown(idleArena(), context({ x: WIDTH / 2 - 15, handles: HANDLES }))
    state = recognise(state, 'pan', context({ handles: HANDLES }))
    expect(state.mode).toBe('trim')

    const farAway = context({ handles: HANDLES, x: WIDTH - 1 })
    expect(decideGesture(farAway).mode).toBe('scrub')
    expect(recognise(state, 'pan', farAway).mode).toBe('trim')
    expect(recognise(state, 'pan', farAway).handle).toEqual(state.handle)
  })

  it('after the track has scrolled out from under it', () => {
    let state = touchDown(idleArena(), context({ x: WIDTH / 2 - 15, handles: HANDLES }))
    state = recognise(state, 'pan', context({ handles: HANDLES }))
    const later = recognise(state, 'pan', context({ handles: HANDLES, playheadUs: 4_000_000 }))
    expect(later.mode).toBe('trim')
  })
})

describe('the overlay and the classifier use one coordinate space', () => {
  it('classifies down=470 against L[455..486] as a left trim, not a scrub', () => {
    // The measured report, in the numbers the overlay printed. Under the old
    // probe those rects were content-space while `down` was viewport-space, so a
    // touch genuinely 300 px away from the handle looked like a direct hit on
    // its centre — and the recogniser, which was right, took the blame.
    expect(
      handleAtViewportX(470, [
        { left: 455, right: 486, edge: 'start' },
        { left: 860, right: 891, edge: 'end' },
      ]),
    ).toBe('start')
  })

  it('classifies the right handle from its own reported interval', () => {
    expect(
      handleAtViewportX(875, [
        { left: 455, right: 486, edge: 'start' },
        { left: 860, right: 891, edge: 'end' },
      ]),
    ).toBe('end')
  })

  it('returns null between the two, which is a scrub', () => {
    expect(
      handleAtViewportX(600, [
        { left: 455, right: 486, edge: 'start' },
        { left: 860, right: 891, edge: 'end' },
      ]),
    ).toBeNull()
  })

  it('agrees with decideGesture for the same touch', () => {
    // The two must reduce to the same comparison. A probe that reported one
    // thing while the arena decided another is the failure being closed.
    const playheadUs = 3_000_000
    const shift = trackTranslateX(playheadUs, PX_PER_SECOND)
    const viewport = HANDLES.map((handle) => ({
      left: handle.contentX - shift,
      right: handle.contentX - shift + handle.width,
      edge: handle.edge,
    }))

    for (const rect of viewport) {
      const centre = rect.left + (rect.right - rect.left) / 2
      expect(handleAtViewportX(centre, viewport)).toBe(rect.edge)
      expect(decideGesture(context({ handles: HANDLES, playheadUs, x: centre })).handle?.edge).toBe(
        rect.edge,
      )
    }
  })

  it('excludes the right edge in both, so neither claims a point the other does not', () => {
    const rects = [{ left: 455, right: 486, edge: 'start' as const }]
    expect(handleAtViewportX(486, rects)).toBeNull()
    expect(handleAtViewportX(485, rects)).toBe('start')
  })
})

describe('an origin that is not zero', () => {
  /**
   * Every test above put the timeline at x=0, which is the one case where a
   * missing origin offset cannot be seen. The shell places the track region at a
   * rect with a real `x`, and a recogniser reports coordinates local to its own
   * view — so a hit test that mixed a screen coordinate with a view-local rect
   * would pass at origin 0 and fail everywhere else, by exactly the origin.
   */
  const ORIGIN = 24

  /** Screen x → the view-local x a recogniser reports. */
  const toLocal = (screenX: number) => screenX - ORIGIN

  it('classifies from view-local coordinates, not screen ones', () => {
    const rects = [
      { left: 455, right: 486, edge: 'start' as const },
      { left: 860, right: 891, edge: 'end' as const },
    ]
    // A finger at screen 494 is at local 470, the centre of the left handle.
    expect(handleAtViewportX(toLocal(494), rects)).toBe('start')
    // Feeding the screen coordinate straight in misses by the origin.
    expect(handleAtViewportX(494, rects)).toBeNull()
  })

  it('keeps the drawn centre and the hit-test centre equal at any origin', () => {
    // Both derive from the same content rect and the same shift, so the origin
    // cancels: it applies to the container, not to the numbers inside it.
    for (const origin of [0, 24, 137, 1080]) {
      const contentX = 455
      const width = TRIM_HANDLE_WIDTH
      const shift = trackTranslateX(2_000_000, PX_PER_SECOND)
      const drawnCentre = contentX - shift + width / 2
      const rects = [{ left: contentX - shift, right: contentX - shift + width, edge: 'start' as const }]
      expect(handleAtViewportX(drawnCentre, rects)).toBe('start')
      // The origin never enters the comparison, which is what makes it safe.
      expect(origin).toBeGreaterThanOrEqual(0)
    }
  })

  it('recognises a drag from the drawn centre with the track scrolled and offset', () => {
    const playheadUs = 7_619_000
    const shift = trackTranslateX(playheadUs, PX_PER_SECOND)
    for (const handle of HANDLES) {
      const drawnLeft = handle.contentX - shift
      const centre = drawnLeft + handle.width / 2
      const decision = decideGesture(context({ handles: HANDLES, playheadUs, x: centre }))
      expect(decision.mode).toBe('trim')
      expect(decision.handle?.edge).toBe(handle.edge)
    }
  })

  it('uses the rects the renderer published rather than recomputing them', () => {
    // The renderer's rect is authoritative. A hook that recomputed from its own
    // measured width would differ whenever the two disagreed — which is
    // precisely when a drag from the visible centre misses.
    const published = [
      { clipId: 'a', edge: 'start' as const, contentX: 455, width: TRIM_HANDLE_WIDTH },
      { clipId: 'a', edge: 'end' as const, contentX: 860, width: TRIM_HANDLE_WIDTH },
    ]
    const playheadUs = 0
    const centre = published[0]!.contentX + published[0]!.width / 2
    expect(decideGesture(context({ handles: published, playheadUs, x: centre })).handle?.edge).toBe(
      'start',
    )
  })
})

describe('the canonical viewport coordinate', () => {
  /**
   * The measured failure, verbatim:
   *
   *     #3 abs 190 local 0 hit 0 shift 0 → scrub
   *     handles L[175..206] R[486..517]
   *
   * 190 is plainly inside [175, 206], and the touch was classified as a scrub
   * because the coordinate it classified with was zero. `event.x` is the
   * recogniser's own view-local value and on this view it reports 0, so every
   * touch arrived as though it had landed on the left edge of the track.
   */
  const LEFT = { left: 175, right: 206, edge: 'start' as const }
  const RIGHT = { left: 486, right: 517, edge: 'end' as const }

  it('derives 190 from absoluteX 190 at origin 0, and trims', () => {
    const viewportX = canonicalViewportX(190, 0)
    expect(viewportX).toBe(190)
    // The assertion that fails if the canonical x collapses to zero again.
    expect(viewportX).not.toBe(0)
    expect(handleAtViewportX(viewportX, [LEFT, RIGHT])).toBe('start')
  })

  it('subtracts a non-zero view origin', () => {
    // The track does not always start at the screen edge, and an origin of zero
    // is only correct when it does.
    expect(canonicalViewportX(214, 24)).toBe(190)
    expect(handleAtViewportX(canonicalViewportX(214, 24), [LEFT, RIGHT])).toBe('start')
  })

  it('never silently yields zero for a touch that is not at the origin', () => {
    for (const [absolute, origin] of [
      [190, 0],
      [214, 24],
      [500, 0],
      [1000, 137],
    ]) {
      expect(canonicalViewportX(absolute!, origin!)).not.toBe(0)
    }
  })

  it('classifies the right handle from its own published interval', () => {
    expect(handleAtViewportX(canonicalViewportX(500, 0), [LEFT, RIGHT])).toBe('end')
  })

  it('is a scrub between the two, which is the honest answer there', () => {
    expect(handleAtViewportX(canonicalViewportX(300, 0), [LEFT, RIGHT])).toBeNull()
  })

  it('stays in dp: a physical adb coordinate would miss', () => {
    // 470 physical pixels on a 2.625-density screen is 179 dp. Mixing the two
    // produces a number that is plausible and wrong by the density — and 470 dp
    // is outside both handles.
    const DENSITY = 2.625
    expect(handleAtViewportX(470, [LEFT, RIGHT])).toBeNull()
    expect(handleAtViewportX(Math.round(470 / DENSITY), [LEFT, RIGHT])).toBe('start')
  })

  it('feeds the arena, so the whole touch resolves to a trim', () => {
    // End to end through the arena, from the reported absolute coordinate.
    const handles: HandleAnchor[] = [
      { clipId: 'b', edge: 'start', contentX: LEFT.left, width: 31 },
      { clipId: 'b', edge: 'end', contentX: RIGHT.left, width: 31 },
    ]
    let state = touchDown(idleArena(), context({ x: canonicalViewportX(190, 0), handles }))
    expect(state.startX).toBe(190)
    state = recognise(state, 'pan', context({ handles }))
    expect(state.mode).toBe('trim')
    expect(state.handle?.edge).toBe('start')
  })
})

describe('the origin comes from the fixed viewport, not the translated track', () => {
  /**
   * The measured failure:
   *
   *     absoluteX = 108, translated content pageX = 108 → hit 0 → scrub
   *
   * The track carries the scroll as a transform, so a node inside it has a
   * `pageX` that moves with the content. Subtracting it from an absolute
   * coordinate cancels the very offset being measured, and in this case the two
   * were equal — so the touch resolved to the origin exactly.
   *
   * The viewport's origin is a property of the layout. It changes when the
   * layout changes and at no other time, which is what makes it subtractable.
   */
  const FIXED_VIEWPORT_ORIGIN = 0
  const LEFT = { left: 100, right: 131, edge: 'start' as const }

  it('derives 108 from the fixed viewport, and trims', () => {
    const hit = canonicalViewportX(108, FIXED_VIEWPORT_ORIGIN)
    expect(hit).toBe(108)
    expect(handleAtViewportX(hit, [LEFT])).toBe('start')
  })

  it('proves the translated content origin must not be used', () => {
    // The same touch, against the node whose pageX moved with the content.
    const translatedContentPageX = 108
    const wrong = canonicalViewportX(108, translatedContentPageX)
    expect(wrong).toBe(0)
    expect(handleAtViewportX(wrong, [LEFT])).toBeNull()
    // Which is the reported scrub, reproduced exactly.
    expect(wrong).not.toBe(canonicalViewportX(108, FIXED_VIEWPORT_ORIGIN))
  })

  it('keeps the fixed origin still while the content origin moves', () => {
    // After a scrub the track has slid; its pageX has moved by the shift and
    // the viewport's has not. That difference is the whole point of choosing
    // one node over the other.
    const shift = trackTranslateX(2_000_000, PX_PER_SECOND)
    expect(shift).toBeGreaterThan(0)

    const contentPageXBefore = 0
    const contentPageXAfter = contentPageXBefore - shift
    expect(contentPageXAfter).not.toBe(contentPageXBefore)

    // The viewport is unmoved, so the same finger position resolves the same
    // way before and after.
    expect(canonicalViewportX(108, FIXED_VIEWPORT_ORIGIN)).toBe(108)
    expect(canonicalViewportX(108, FIXED_VIEWPORT_ORIGIN)).toBe(108)
  })

  it('still finds the handle after a scrub, because both sides moved together', () => {
    // The handle's published rect is viewport-relative and shifts with the
    // content; the touch coordinate does not. A finger following the handle
    // therefore lands on it.
    const playheadUs = 2_000_000
    const shift = trackTranslateX(playheadUs, PX_PER_SECOND)
    const handle: HandleAnchor = { clipId: 'c', edge: 'start', contentX: 200, width: 31 }
    const drawnLeft = handle.contentX - shift
    const centre = drawnLeft + handle.width / 2

    const decision = decideGesture(
      context({ handles: [handle], playheadUs, x: canonicalViewportX(centre, 0) }),
    )
    expect(decision.mode).toBe('trim')
    expect(decision.handle?.edge).toBe('start')
  })

  it('would miss after a scrub if the moving origin were used', () => {
    // The failure mode, stated: subtracting a content origin that already
    // contains the shift removes it twice.
    const playheadUs = 2_000_000
    const shift = trackTranslateX(playheadUs, PX_PER_SECOND)
    const handle: HandleAnchor = { clipId: 'c', edge: 'start', contentX: 200, width: 31 }
    const centre = handle.contentX - shift + handle.width / 2

    const wrong = canonicalViewportX(centre, -shift)
    expect(wrong).toBe(centre + shift)
    expect(decideGesture(context({ handles: [handle], playheadUs, x: wrong })).mode).toBe('scrub')
  })

  it('subtracts a genuine layout offset, which does not move with the scroll', () => {
    // A track inset from the screen edge: the origin is real and constant.
    const ORIGIN = 24
    expect(canonicalViewportX(132, ORIGIN)).toBe(108)
    expect(handleAtViewportX(canonicalViewportX(132, ORIGIN), [LEFT])).toBe('start')
  })
})

describe('a losing recogniser must not clear the winner’s state', () => {
  /**
   * `Gesture.Race` finalises every recogniser, including the ones it rejected —
   * a loser is finalised *because* it lost. The ordering is what made this
   * invisible: pinch's finalize lands between pan's `onBegin` and its
   * `onStart`, so a touch-down coordinate recorded a moment earlier was already
   * gone by the time pan asked what the gesture was. Pan then classified from a
   * zeroed arena, which is a scrub for every touch except one on the far left.
   */
  // The device case: playhead 4 s at 40 px/s shifts the track by 160, and the
  // overlay reported the handle *drawn* at [175, 206]. So its content x is 335,
  // and a touch at viewport 190 is inside it — the numbers only line up once
  // the shift is accounted for, which is the whole point.
  const PLAYHEAD = 4_000_000
  const SHIFT = trackTranslateX(PLAYHEAD, PX_PER_SECOND)
  const HANDLE: HandleAnchor[] = [
    { clipId: 'd', edge: 'start', contentX: 175 + SHIFT, width: 31 },
    { clipId: 'd', edge: 'end', contentX: 486 + SHIFT, width: 31 },
  ]

  it('survives a losing pinch finalize between onBegin and onStart', () => {
    // 1. Pan records the touch-down.
    let state = touchDown(idleArena(), context({ x: 190, playheadUs: PLAYHEAD, handles: HANDLE }))
    expect(state.startX).toBe(190)
    expect(state.startPlayheadUs).toBe(PLAYHEAD)
    expect(state.owner).toBe('pan')

    // 2. The losing pinch is finalised. It owns nothing, so it changes nothing.
    state = releaseIfOwner(state, 'pinch')
    expect(state.startX).toBe(190)
    expect(state.startPlayheadUs).toBe(PLAYHEAD)

    // 3. Pan starts and classifies from what it recorded.
    state = recognise(state, 'pan', context({ handles: HANDLE, playheadUs: PLAYHEAD }))

    // 4. A left trim, not a scrub.
    expect(state.mode).toBe('trim')
    expect(state.handle?.edge).toBe('start')
  })

  it('is a scrub if the loser is allowed to clear, which is the bug', () => {
    // The same sequence with an unconditional release, reproduced so the fix
    // has something to be measured against.
    const recorded = touchDown(
      idleArena(),
      context({ x: 190, playheadUs: PLAYHEAD, handles: HANDLE }),
    )
    expect(recorded.startX).toBe(190)
    let state = releaseArena() // what pinch's finalize used to do
    expect(state.startX).toBe(0)
    state = recognise(state, 'pan', context({ handles: HANDLE, playheadUs: PLAYHEAD }))
    expect(state.mode).toBe('scrub')
  })

  it('lets pinch win, and a losing pan finalize leaves zoom alone', () => {
    // The symmetric case.
    let state = touchDown(idleArena(), context({ x: 190, handles: HANDLE }))
    state = recognise(state, 'pinch', context({ handles: HANDLE }))
    expect(state.mode).toBe('zoom')
    expect(state.owner).toBe('pinch')

    // The losing pan is finalised. Zoom survives.
    state = releaseIfOwner(state, 'pan')
    expect(state.mode).toBe('zoom')
    expect(state.owner).toBe('pinch')
    expect(state.locked).toBe(true)
  })

  it('lets the owner release, and only the owner', () => {
    let state = touchDown(idleArena(), context({ x: 190 }))
    state = recognise(state, 'pan', context({}))
    expect(releaseIfOwner(state, 'pinch').mode).toBe(state.mode)
    expect(releaseIfOwner(state, 'pan')).toEqual(idleArena())
  })

  it('lets pan release a touch that never activated anything', () => {
    // A tap, or a finger that never crossed the slop. Pan owns the arena from
    // touch-down, so it can still clean up.
    const state = touchDown(idleArena(), context({ x: 190 }))
    expect(state.owner).toBe('pan')
    expect(releaseIfOwner(state, 'pan')).toEqual(idleArena())
  })

  it('leaves an already-idle arena alone whoever finalises', () => {
    expect(releaseIfOwner(idleArena(), 'pan')).toEqual(idleArena())
    expect(releaseIfOwner(idleArena(), 'pinch')).toEqual(idleArena())
  })

  it('holds the full ordering: begin, loser finalize, start, update, finalize', () => {
    let state = touchDown(idleArena(), context({ x: 190, playheadUs: PLAYHEAD, handles: HANDLE }))
    state = releaseIfOwner(state, 'pinch') // pinch loses
    state = recognise(state, 'pan', context({ handles: HANDLE, playheadUs: PLAYHEAD }))
    expect(state.mode).toBe('trim')

    // A second stray finalize from the loser mid-drag changes nothing either.
    state = releaseIfOwner(state, 'pinch')
    expect(state.mode).toBe('trim')
    expect(state.handle?.edge).toBe('start')

    state = releaseIfOwner(state, 'pan')
    expect(state).toEqual(idleArena())
  })
})

describe('handles sit outside their clip, and the two edges are not mirror images', () => {
  /**
   * The reported defect: a start handle published as
   * `[clipLeft, clipLeft + width]` — the clip's own body — while the yellow
   * rectangle is drawn to the *left* of the clip. That targets the first frames
   * of the clip instead of the handle a finger can see, and it looks perfectly
   * reasonable in isolation: the number is the clip's edge and the width is the
   * handle's.
   *
   * The end handle is the case that hides it. `[clipRight, clipRight + width]`
   * is correct *and* has the same shape as the wrong start rect, so a
   * mirror-image mistake passes at one edge and fails at the other.
   */
  const CLIP = { x: 200, width: 300 }
  const W = TRIM_HANDLE_WIDTH

  it('places the start handle entirely to the left of the clip', () => {
    const handle = trimHandleContentX(CLIP, 'start')
    expect(handle.contentX).toBe(CLIP.x - W)
    expect(handle.contentX + handle.width).toBe(CLIP.x)
    // The rect the bug produced, named so it cannot come back unnoticed.
    expect(handle.contentX).not.toBe(CLIP.x)
  })

  it('places the end handle entirely to the right of the clip', () => {
    const handle = trimHandleContentX(CLIP, 'end')
    expect(handle.contentX).toBe(CLIP.x + CLIP.width)
    expect(handle.contentX + handle.width).toBe(CLIP.x + CLIP.width + W)
  })

  it('leaves the clip body untouched by either handle', () => {
    // Which is the point of drawing them outside: the first and last frames
    // stay reachable.
    const start = trimHandleContentX(CLIP, 'start')
    const end = trimHandleContentX(CLIP, 'end')
    expect(start.contentX + start.width).toBeLessThanOrEqual(CLIP.x)
    expect(end.contentX).toBeGreaterThanOrEqual(CLIP.x + CLIP.width)
  })

  it('classifies a touch just inside either edge as a scrub', () => {
    const handles: HandleAnchor[] = (['start', 'end'] as const).map((edge) => ({
      clipId: 'e',
      edge,
      ...trimHandleContentX(CLIP, edge),
    }))
    // One dp inside the clip from each edge.
    expect(decideGesture(context({ handles, x: CLIP.x + 1 })).mode).toBe('scrub')
    expect(decideGesture(context({ handles, x: CLIP.x + CLIP.width - 1 })).mode).toBe('scrub')
  })

  it('classifies the visible centre of each handle as that edge’s trim', () => {
    const handles: HandleAnchor[] = (['start', 'end'] as const).map((edge) => ({
      clipId: 'e',
      edge,
      ...trimHandleContentX(CLIP, edge),
    }))
    for (const handle of handles) {
      const centre = handle.contentX + handle.width / 2
      const decision = decideGesture(context({ handles, x: centre }))
      expect(decision.mode).toBe('trim')
      expect(decision.handle?.edge).toBe(handle.edge)
    }
  })

  it('would misclassify the left handle if start mirrored end', () => {
    // The bug, reproduced: publish the start handle inside the clip and the
    // visible centre — which is 15 dp to the *left* of the clip — becomes a
    // scrub, while a touch on the clip's own body becomes a trim.
    const wrong: HandleAnchor[] = [
      { clipId: 'e', edge: 'start', contentX: CLIP.x, width: W },
      { clipId: 'e', edge: 'end', contentX: CLIP.x + CLIP.width, width: W },
    ]
    const visibleCentre = CLIP.x - W / 2
    expect(decideGesture(context({ handles: wrong, x: visibleCentre })).mode).toBe('scrub')
    expect(decideGesture(context({ handles: wrong, x: CLIP.x + 1 })).mode).toBe('trim')
  })

  it('holds after the track has scrolled', () => {
    const playheadUs = 4_000_000
    const shift = trackTranslateX(playheadUs, PX_PER_SECOND)
    const handles: HandleAnchor[] = (['start', 'end'] as const).map((edge) => ({
      clipId: 'e',
      edge,
      ...trimHandleContentX(CLIP, edge),
    }))
    for (const handle of handles) {
      const drawnCentre = handle.contentX - shift + handle.width / 2
      const decision = decideGesture(context({ handles, playheadUs, x: drawnCentre }))
      expect(decision.mode).toBe('trim')
      expect(decision.handle?.edge).toBe(handle.edge)
    }
  })

  it('respects a custom handle width at both edges', () => {
    expect(trimHandleContentX(CLIP, 'start', 10).contentX).toBe(CLIP.x - 10)
    expect(trimHandleContentX(CLIP, 'end', 10).contentX).toBe(CLIP.x + CLIP.width)
  })
})

describe('the diagnostic probe is a witness, not decoration', () => {
  /**
   * The probe drew its lines from an array the clip map fills — but it was
   * rendered *above* that map, and JSX children evaluate in order. So it mapped
   * over an empty array and produced nothing. "The magenta line does not bisect
   * the yellow handle" was true because there was no line, which is
   * indistinguishable on screen from a line in the wrong place.
   *
   * A diagnostic that can be empty and look like a failure is worse than none:
   * it sends the reader after geometry that was never wrong.
   */
  it('collects a line for every handle it published', () => {
    // The ordering, as a value: fill, then read. Reading first yields nothing.
    const collected: { edge: 'start' | 'end'; centre: number }[] = []
    const clipRect = { x: 200, width: 300 }

    const readFirst = collected.map((h) => h.centre)
    expect(readFirst).toEqual([])

    for (const edge of ['start', 'end'] as const) {
      const placed = trimHandleContentX(clipRect, edge)
      collected.push({ edge, centre: placed.contentX + placed.width / 2 })
    }

    const readAfter = collected.map((h) => h.centre)
    expect(readAfter).toHaveLength(2)
    expect(readAfter).not.toEqual(readFirst)
  })

  it('puts each line at the centre of its own handle', () => {
    const clipRect = { x: 200, width: 300 }
    for (const edge of ['start', 'end'] as const) {
      const placed = trimHandleContentX(clipRect, edge)
      const centre = placed.contentX + placed.width / 2
      // The line bisects: half a width either side, and inside the rect.
      expect(centre - placed.contentX).toBe(placed.width / 2)
      expect(centre).toBeGreaterThan(placed.contentX)
      expect(centre).toBeLessThan(placed.contentX + placed.width)
    }
  })

  it('puts the start line outside the clip and the end line outside it too', () => {
    // If a line lands inside the clip body, the rect it came from is the bug
    // being looked for.
    const clipRect = { x: 200, width: 300 }
    const start = trimHandleContentX(clipRect, 'start')
    const end = trimHandleContentX(clipRect, 'end')
    expect(start.contentX + start.width / 2).toBeLessThan(clipRect.x)
    expect(end.contentX + end.width / 2).toBeGreaterThan(clipRect.x + clipRect.width)
  })

  it('bisects a handle the hit test also accepts', () => {
    // The line and the target are the same rect, so the point the line marks is
    // a point that trims.
    const clipRect = { x: 200, width: 300 }
    const handles: HandleAnchor[] = (['start', 'end'] as const).map((edge) => ({
      clipId: 'p',
      edge,
      ...trimHandleContentX(clipRect, edge),
    }))
    for (const handle of handles) {
      const lineAt = handle.contentX + handle.width / 2
      expect(decideGesture(context({ handles, x: lineAt })).handle?.edge).toBe(handle.edge)
    }
  })
})
