import {
  clampMicros,
  clipDuration,
  layout as layoutClips,
  projectDuration,
  trimTo,
  useVideoEditor,
  useVideoProject,
  useVideoSelection,
  useVideoStore,
  type Micros,
  type VideoClip,
} from '@pictor/video-core'
import { useCallback, useEffect, useMemo, useRef } from 'react'
import { Gesture, type ComposedGesture } from 'react-native-gesture-handler'
import { runOnJS, useSharedValue, type SharedValue } from 'react-native-reanimated'
import { TRIM_HANDLE_WIDTH } from './VideoCenteredTimeline'

/**
 * What a finger on the centred timeline means.
 *
 * Four gestures share one track:
 *
 * | | tap | scrub | trim | zoom |
 * | --- | --- | --- | --- | --- |
 * | Recognised by | lift within slop | drag past slop | drag past slop from a selected handle | two fingers |
 * | Changes | the selection | the playhead | one clip's edge | the scale |
 * | Neighbours | — | — | untouched until commit | — |
 * | History | none | none | one entry per drag | none |
 *
 * ## Meaning is decided once, and then locked
 *
 * `Gesture.Race` lets exactly one recogniser win, and the losers are told to
 * fail for the rest of the touch. That is what stops a second finger converting
 * a scrub into something else: once Pan has activated, Pinch cannot start, and
 * the extra pointer only moves Pan's centroid. The arena below enforces the same
 * rule independently — {@link addPointer} changes nothing once locked — because
 * a recogniser configuration is easy to alter by accident and awkward to test,
 * and the rule is the part that matters.
 *
 * A pan resolves to scrub or trim by where it **started**. A trim that began on
 * a handle stays a trim when the finger has travelled well past the neighbouring
 * clip, which is the entire point of a drag.
 *
 * ## Coordinates never leave the UI thread
 *
 * A scrub reads finger positions at display rate and writes the playhead shared
 * value in the worklet. The *player* is a JS call, so it is seeked on a throttle
 * — {@link SEEK_INTERVAL_MS} — rather than sixty times a second: the line leads
 * the picture during a fast drag and they converge when the finger stops.
 * Trimming is different, because it edits the document, so every update crosses
 * to JS. That is what live-apply costs, and only trim pays it.
 *
 * ## What replaced the responder
 *
 * This was `onStartShouldSetResponder` and friends. That could not express a
 * slop threshold, a second pointer, a pinch, or "this touch is a trim and will
 * stay a trim" — each had to be re-derived from raw coordinates on every move,
 * on the JS thread.
 *
 * @experimental
 */

/**
 * How far a finger may travel before it stops being a tap, in dp.
 *
 * Android's own value. Below it a tap on a clip becomes a one-microsecond scrub
 * and the clip is never selected; well above it a deliberate small nudge does
 * nothing at all.
 *
 * @experimental
 */
export const TOUCH_SLOP = 8

/** How often a scrub may seek the player, in milliseconds. @experimental */
export const SEEK_INTERVAL_MS = 60

/** What a touch is doing. @experimental */
export type TimelineGestureMode = 'idle' | 'scrub' | 'trim' | 'zoom'

/**
 * A trim handle, in the time domain rather than in pixels.
 *
 * Stored as a time because the scroll moves on the UI thread between React
 * renders: a pixel position computed at render time is stale by however far
 * playback has advanced since, and a trim would start on whatever happened to be
 * under the finger a frame ago.
 *
 * @experimental
 */
export interface HandleAnchor {
  clipId: string
  edge: 'start' | 'end'
  /** Where the edge sits on the timeline. */
  timeUs: Micros
}

/**
 * Everything a decision needs, as plain numbers.
 *
 * Passed rather than closed over, so the same call can be made from a worklet
 * and from a test.
 *
 * @experimental
 */
export interface GestureContext {
  /** Viewport x of the touch. */
  x: number
  widthPx: number
  pxPerSecond: number
  playheadUs: Micros
  handles: readonly HandleAnchor[]
}

/** What a touch-down resolved to. @experimental */
export interface GestureDecision {
  mode: 'scrub' | 'trim'
  /** The handle being dragged, when this is a trim. */
  handle: HandleAnchor | null
}

/**
 * Where a handle sits in the viewport, given the live playhead.
 *
 * @experimental
 */
export function handleRectFor(
  handle: HandleAnchor,
  context: Pick<GestureContext, 'widthPx' | 'pxPerSecond' | 'playheadUs'>,
): { x: number; width: number } {
  'worklet'
  const offsetPx = ((handle.timeUs - context.playheadUs) * context.pxPerSecond) / 1_000_000
  const edgeX = context.widthPx / 2 + offsetPx
  return {
    x: handle.edge === 'start' ? edgeX - TRIM_HANDLE_WIDTH : edgeX,
    width: TRIM_HANDLE_WIDTH,
  }
}

/**
 * What this touch is going to be.
 *
 * A handle wins over the track beneath it: handles are drawn *over* their
 * neighbours by design, so a touch inside one is unambiguous even though the
 * neighbouring clip's body is there too.
 *
 * Self-contained, and it has to stay that way — it is called from a worklet, and
 * a `'worklet'` function that calls another one is undefined on the JS thread.
 *
 * @experimental
 */
export function decideGesture(context: GestureContext): GestureDecision {
  'worklet'
  for (let i = 0; i < context.handles.length; i += 1) {
    const handle = context.handles[i]!
    const offsetPx = ((handle.timeUs - context.playheadUs) * context.pxPerSecond) / 1_000_000
    const edgeX = context.widthPx / 2 + offsetPx
    const left = handle.edge === 'start' ? edgeX - TRIM_HANDLE_WIDTH : edgeX
    if (context.x >= left && context.x < left + TRIM_HANDLE_WIDTH) {
      return { mode: 'trim', handle }
    }
  }
  return { mode: 'scrub', handle: null }
}

/**
 * The arena, as a value.
 *
 * Separated from the recognisers so the rules that matter — slop, locking, a
 * second pointer, an interruption — are testable without a touchscreen. The
 * recognisers drive this; they are not consulted about what it means.
 *
 * @experimental
 */
export interface ArenaState {
  mode: TimelineGestureMode
  /** True once a recogniser has won. Nothing may change the mode afterwards. */
  locked: boolean
  handle: HandleAnchor | null
  pointers: number
  /** Viewport x at touch-down. */
  startX: number
  /** Playhead at touch-down. Every scrub update measures from this. */
  startPlayheadUs: Micros
}

/** @experimental */
export function idleArena(): ArenaState {
  'worklet'
  return { mode: 'idle', locked: false, handle: null, pointers: 0, startX: 0, startPlayheadUs: 0 }
}

/** A finger went down. Nothing is decided yet — that needs movement. @experimental */
export function touchDown(state: ArenaState, context: GestureContext): ArenaState {
  'worklet'
  if (state.locked) return state
  return {
    mode: state.mode,
    locked: false,
    handle: null,
    pointers: state.pointers + 1,
    startX: context.x,
    startPlayheadUs: context.playheadUs,
  }
}

/**
 * A recogniser won. From here the meaning cannot change.
 *
 * @experimental
 */
export function recognise(
  state: ArenaState,
  gesture: 'pan' | 'pinch',
  context: GestureContext,
): ArenaState {
  'worklet'
  if (state.locked) return state
  if (gesture === 'pinch') {
    return {
      mode: 'zoom',
      locked: true,
      handle: null,
      pointers: state.pointers,
      startX: state.startX,
      startPlayheadUs: state.startPlayheadUs,
    }
  }
  // Decided from the touch-down x, never the current one.
  let decided: GestureDecision = { mode: 'scrub', handle: null }
  for (let i = 0; i < context.handles.length; i += 1) {
    const handle = context.handles[i]!
    const offsetPx = ((handle.timeUs - context.playheadUs) * context.pxPerSecond) / 1_000_000
    const edgeX = context.widthPx / 2 + offsetPx
    const left = handle.edge === 'start' ? edgeX - TRIM_HANDLE_WIDTH : edgeX
    if (state.startX >= left && state.startX < left + TRIM_HANDLE_WIDTH) {
      decided = { mode: 'trim', handle }
      break
    }
  }
  return {
    mode: decided.mode,
    locked: true,
    handle: decided.handle,
    pointers: state.pointers,
    startX: state.startX,
    startPlayheadUs: state.startPlayheadUs,
  }
}

/**
 * Another finger arrived.
 *
 * Once locked this changes the mode not at all. The failure it prevents is
 * specific: a second pointer landing on a trim handle mid-scrub, and the scrub
 * silently becoming a trim on a clip the user never meant to touch.
 *
 * @experimental
 */
export function addPointer(state: ArenaState): ArenaState {
  'worklet'
  return {
    mode: state.mode,
    locked: state.locked,
    handle: state.handle,
    pointers: state.pointers + 1,
    startX: state.startX,
    startPlayheadUs: state.startPlayheadUs,
  }
}

/** A finger lifted. @experimental */
export function removePointer(state: ArenaState): ArenaState {
  'worklet'
  return {
    mode: state.mode,
    locked: state.locked,
    handle: state.handle,
    pointers: state.pointers > 0 ? state.pointers - 1 : 0,
    startX: state.startX,
    startPlayheadUs: state.startPlayheadUs,
  }
}

/** The touch ended or was interrupted. @experimental */
export function releaseArena(): ArenaState {
  'worklet'
  return { mode: 'idle', locked: false, handle: null, pointers: 0, startX: 0, startPlayheadUs: 0 }
}

/**
 * Counters for a development overlay. Never shown by default.
 *
 * Recognitions rather than raw touches: the question these answer is "did the
 * arena decide what I meant", which a stream of coordinates cannot tell you.
 *
 * @experimental
 */
export interface GestureCounters {
  taps: SharedValue<number>
  scrubStarts: SharedValue<number>
  scrubEnds: SharedValue<number>
  trimStarts: SharedValue<number>
  trimEnds: SharedValue<number>
  pinchStarts: SharedValue<number>
  pinchEnds: SharedValue<number>
  /** Touches that ended with no recogniser having won. */
  unrecognised: SharedValue<number>
}

/** @experimental */
export interface TimelineGestureOptions {
  /** Track width, for the viewport. */
  widthPx: number
  /** Horizontal scale. Pinch changes it through {@link TimelineGestureOptions.onZoom}. */
  pxPerSecond: number
  /** The playhead, on the UI thread. A scrub writes to it directly. */
  playhead: SharedValue<Micros>
  /** Seek the player. Called on a throttle during a scrub, and once at the end. */
  onSeek?: (timeUs: Micros) => void
  /** Called once when a scrub begins, so a host can pause. */
  onScrubStart?: () => void
  /** Called with a new scale during a pinch. Omit to leave zoom inert. */
  onZoom?: (pxPerSecond: number) => void
  /** Called when a tap changes the selection, so a host can reveal the clip rail. */
  onSelect?: (clipId: string | null) => void
}

/** @experimental */
export interface TimelineGestures {
  /** Hand to a `<GestureDetector>`. */
  gesture: ComposedGesture
  /** What the touch is currently doing, readable from the UI thread. */
  mode: SharedValue<TimelineGestureMode>
  counters: GestureCounters
}

/** @experimental */
export function useTimelineGestures(options: TimelineGestureOptions): TimelineGestures {
  const store = useVideoStore()
  const project = useVideoProject()
  const editor = useVideoEditor()
  const [selection, select] = useVideoSelection()

  const { playhead, widthPx, pxPerSecond } = options

  const placements = useMemo(() => layoutClips(project), [project])
  const durationUs = useMemo(() => projectDuration(project), [project])

  const arena = useSharedValue<ArenaState>(idleArena())
  const mode = useSharedValue<TimelineGestureMode>('idle')
  const lastSeekMs = useSharedValue(0)
  const pinchBase = useSharedValue(pxPerSecond)

  const taps = useSharedValue(0)
  const scrubStarts = useSharedValue(0)
  const scrubEnds = useSharedValue(0)
  const trimStarts = useSharedValue(0)
  const trimEnds = useSharedValue(0)
  const pinchStarts = useSharedValue(0)
  const pinchEnds = useSharedValue(0)
  const unrecognised = useSharedValue(0)
  const counters: GestureCounters = {
    taps,
    scrubStarts,
    scrubEnds,
    trimStarts,
    trimEnds,
    pinchStarts,
    pinchEnds,
    unrecognised,
  }

  /**
   * The selected clip's handles, as times.
   *
   * Recomputed only when the selection or the layout changes — never on a
   * playhead tick, which is what keeps a scrub free of React.
   */
  const handles = useSharedValue<HandleAnchor[]>([])
  useEffect(() => {
    handles.value = placements
      .filter((placement) => selection.includes(placement.clip.id))
      .flatMap((placement) => [
        { clipId: placement.clip.id, edge: 'start' as const, timeUs: placement.start },
        { clipId: placement.clip.id, edge: 'end' as const, timeUs: placement.end },
      ])
  }, [placements, selection, handles])

  const width = useSharedValue(widthPx)
  width.value = widthPx
  const scale = useSharedValue(pxPerSecond)
  scale.value = pxPerSecond
  const duration = useSharedValue(durationUs)
  duration.value = durationUs

  // Read through a ref so the worklets never need rebuilding when a callback
  // changes identity. A gesture rebuilt mid-touch is a dropped touch.
  const callbacks = useRef(options)
  callbacks.current = options

  const batchOpen = useRef(false)
  const trimOrigin = useRef<{ clip: VideoClip; edge: 'start' | 'end' } | null>(null)

  const closeBatch = useCallback(
    (cancelled: boolean) => {
      if (!batchOpen.current) return
      batchOpen.current = false
      store.dispatch({ type: cancelled ? 'history/cancelBatch' : 'history/endBatch' })
    },
    [store],
  )

  // An unmount mid-gesture must not leave a batch open: the next unrelated edit
  // would join it and one undo would walk back two things.
  useEffect(() => () => closeBatch(true), [closeBatch])

  const seekPlayer = useCallback((timeUs: number) => {
    callbacks.current.onSeek?.(timeUs)
  }, [])

  const beginScrub = useCallback(() => {
    // Measured on the reference: touching the track pauses, and release does not
    // resume. Resuming would fight someone scrubbing to look at a frame.
    callbacks.current.onScrubStart?.()
  }, [])

  const endScrub = useCallback(
    (timeUs: number) => {
      const target = clampMicros(
        Math.round(timeUs),
        0,
        projectDuration(store.getState().project),
      )
      store.seek(target)
      callbacks.current.onSeek?.(target)
    },
    [store],
  )

  const startTrim = useCallback(
    (clipId: string) => {
      const clip = store.getState().project.clips.find((c) => c.id === clipId)
      if (!clip) return
      trimOrigin.current = { clip, edge: 'start' }
      batchOpen.current = true
      store.dispatch({ type: 'history/beginBatch' })
    },
    [store],
  )

  const updateTrim = useCallback(
    (clipId: string, edge: 'start' | 'end', deltaPx: number, currentScale: number) => {
      const origin = trimOrigin.current
      if (!origin || origin.clip.id !== clipId) return
      const clip = origin.clip
      const speed = clip.speed > 0 ? clip.speed : 1
      // Measured from the clip as it was at touch-down, never from the clip as
      // it is becoming: applying each frame to the previous result makes the
      // handle creep away from the finger.
      const deltaUs = Math.round((deltaPx / currentScale) * 1_000_000 * speed)
      const sourceTime = edge === 'start' ? clip.sourceIn + deltaUs : clip.sourceOut + deltaUs
      editor.trim(clip.id, trimTo(clip, edge === 'start' ? 'left' : 'right', sourceTime))
    },
    [editor],
  )

  const endTrim = useCallback(
    (clipId: string, edge: 'start' | 'end', cancelled: boolean) => {
      closeBatch(cancelled)
      trimOrigin.current = null
      if (cancelled) return
      // Measured: on release the edited edge is scrolled to the playhead. Under
      // a centred playhead that is not decoration — the edited edge is the frame
      // that should be showing.
      const next = store.getState().project
      let cursor = 0
      for (const clip of next.clips) {
        const span = clipDuration(clip)
        if (clip.id === clipId) {
          const target = clampMicros(
            edge === 'start' ? cursor : cursor + span,
            0,
            projectDuration(next),
          )
          store.seek(target)
          playhead.value = target
          callbacks.current.onSeek?.(target)
          return
        }
        cursor += span
      }
    },
    [closeBatch, store, playhead],
  )

  const applyZoom = useCallback((next: number) => {
    callbacks.current.onZoom?.(next)
  }, [])

  /** A tap selects whatever clip is under it, or clears the selection. */
  const tapAt = useCallback(
    (x: number, atPlayheadUs: number) => {
      const timeUs = clampMicros(
        Math.round(atPlayheadUs + ((x - widthPx / 2) / pxPerSecond) * 1_000_000),
        0,
        durationUs,
      )
      const hit = placements.find((p) => timeUs >= p.start && timeUs < p.end)
      const id = hit ? hit.clip.id : null
      select(id ? [id] : [])
      callbacks.current.onSelect?.(id)
    },
    [placements, pxPerSecond, widthPx, durationUs, select],
  )

  const gesture = useMemo(() => {
    const tap = Gesture.Tap()
      .maxDistance(TOUCH_SLOP)
      .onEnd((event, success) => {
        'worklet'
        if (!success) return
        taps.value += 1
        runOnJS(tapAt)(event.x, playhead.value)
      })

    const pan = Gesture.Pan()
      // The slop threshold, told to the recogniser rather than re-derived from
      // coordinates on every move. Below it the touch is still a tap.
      .minDistance(TOUCH_SLOP)
      .onBegin((event) => {
        'worklet'
        arena.value = touchDown(idleArena(), {
          x: event.x,
          widthPx: width.value,
          pxPerSecond: scale.value,
          playheadUs: playhead.value,
          handles: handles.value,
        })
      })
      .onStart(() => {
        'worklet'
        const next = recognise(arena.value, 'pan', {
          x: arena.value.startX,
          widthPx: width.value,
          pxPerSecond: scale.value,
          playheadUs: playhead.value,
          handles: handles.value,
        })
        arena.value = next
        mode.value = next.mode
        if (next.mode === 'scrub') {
          scrubStarts.value += 1
          runOnJS(beginScrub)()
        } else if (next.mode === 'trim' && next.handle) {
          trimStarts.value += 1
          runOnJS(startTrim)(next.handle.clipId)
        }
      })
      .onUpdate((event) => {
        'worklet'
        const state = arena.value
        if (state.mode === 'scrub') {
          // Inverted: dragging the track right moves time back. Written here, on
          // the UI thread, so the line tracks the finger at display rate.
          const deltaUs = (event.translationX * 1_000_000) / scale.value
          let next = state.startPlayheadUs - deltaUs
          if (next < 0) next = 0
          if (next > duration.value) next = duration.value
          playhead.value = next

          const now = Date.now()
          if (now - lastSeekMs.value >= SEEK_INTERVAL_MS) {
            lastSeekMs.value = now
            runOnJS(seekPlayer)(Math.round(next))
          }
          return
        }
        if (state.mode === 'trim' && state.handle) {
          runOnJS(updateTrim)(
            state.handle.clipId,
            state.handle.edge,
            event.translationX,
            scale.value,
          )
        }
      })
      .onFinalize((_event, success) => {
        'worklet'
        const state = arena.value
        if (state.mode === 'scrub') {
          scrubEnds.value += 1
          runOnJS(endScrub)(playhead.value)
        } else if (state.mode === 'trim' && state.handle) {
          trimEnds.value += 1
          // A gesture that did not succeed was interrupted — a call arriving, a
          // navigation. Rolling the batch back is the same as Cancel, and better
          // than leaving half a drag in the history.
          runOnJS(endTrim)(state.handle.clipId, state.handle.edge, success !== true)
        } else {
          unrecognised.value += 1
        }
        arena.value = releaseArena()
        mode.value = 'idle'
      })

    const pinch = Gesture.Pinch()
      .onStart(() => {
        'worklet'
        const next = recognise(arena.value, 'pinch', {
          x: 0,
          widthPx: width.value,
          pxPerSecond: scale.value,
          playheadUs: playhead.value,
          handles: handles.value,
        })
        arena.value = next
        if (next.mode !== 'zoom') return
        mode.value = 'zoom'
        pinchBase.value = scale.value
        pinchStarts.value += 1
      })
      .onUpdate((event) => {
        'worklet'
        if (arena.value.mode !== 'zoom') return
        // Zoom about the playhead, which is the centre: the time under the line
        // is the one being looked at, and it must not move.
        runOnJS(applyZoom)(pinchBase.value * event.scale)
      })
      .onFinalize(() => {
        'worklet'
        if (arena.value.mode === 'zoom') pinchEnds.value += 1
        arena.value = releaseArena()
        mode.value = 'idle'
      })

    // Race, not Simultaneous. Exactly one wins and the others are told to fail
    // for the rest of the touch, which is what makes the meaning stick: a scrub
    // in progress cannot be turned into a pinch by a second finger landing.
    return Gesture.Race(pinch, pan, tap)
  }, [
    tapAt,
    beginScrub,
    startTrim,
    updateTrim,
    endTrim,
    endScrub,
    seekPlayer,
    applyZoom,
    arena,
    mode,
    playhead,
    handles,
    width,
    scale,
    duration,
    lastSeekMs,
    pinchBase,
    taps,
    scrubStarts,
    scrubEnds,
    trimStarts,
    trimEnds,
    pinchStarts,
    pinchEnds,
    unrecognised,
  ])

  return { gesture, mode, counters }
}
