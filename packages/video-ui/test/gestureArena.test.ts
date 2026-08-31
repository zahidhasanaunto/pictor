import {
  createVideoClip,
  createVideoProject,
  createVideoStore,
  layout as layoutClips,
  projectDuration,
  trimTo,
} from '@pictor/video-core'
import { describe, expect, it } from 'vitest'
import {
  TOUCH_SLOP,
  addPointer,
  decideGesture,
  handleRectFor,
  idleArena,
  recognise,
  releaseArena,
  removePointer,
  touchDown,
  type ArenaState,
  type GestureContext,
  type HandleAnchor,
} from '../src/useTimelineGestures'
import { TRIM_HANDLE_WIDTH } from '../src/VideoCenteredTimeline'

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

/** A selected clip's two handles, at 0 s and 4 s. */
const HANDLES: HandleAnchor[] = [
  { clipId: 'a', edge: 'start', timeUs: 0 },
  { clipId: 'a', edge: 'end', timeUs: 4_000_000 },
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
    expect(handleRectFor(HANDLES[0]!, { widthPx: WIDTH, pxPerSecond: PX_PER_SECOND, playheadUs: 0 }))
      .toEqual({ x: WIDTH / 2 - TRIM_HANDLE_WIDTH, width: TRIM_HANDLE_WIDTH })
  })

  it('moves it as the playhead advances', () => {
    // Handles are stored as times for this reason: a pixel position computed at
    // render time is stale by however far playback advanced since, and a trim
    // would begin on whatever was under the finger a frame ago.
    const at2s = handleRectFor(HANDLES[1]!, {
      widthPx: WIDTH,
      pxPerSecond: PX_PER_SECOND,
      playheadUs: 2_000_000,
    })
    expect(at2s.x).toBe(WIDTH / 2 + 80)
  })

  it('hit-tests against where it is drawn now, not where it was', () => {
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
