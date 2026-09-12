import {
  centeredClipRect,
  clampMicros,
  clipDuration,
  layout as layoutClips,
  projectDuration,
  useVideoProject,
  useVideoSelection,
  useVideoStore,
  type Micros,
  type VideoClip,
} from '@pictor-sdk/video-core'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Gesture, type ComposedGesture } from 'react-native-gesture-handler'
import {
  measure,
  runOnJS,
  useAnimatedRef,
  useSharedValue,
  type AnimatedRef,
  type SharedValue,
} from 'react-native-reanimated'
import type { View } from 'react-native'
import type { AnimatedPlayhead } from './useAnimatedPlayhead'
import { trimHandleContentX, type DrawnHandle } from './VideoCenteredTimeline'
import { createTrimSession, trimBounds } from './trimSession'
import { filmstripRange, type FilmstripOrigin } from './trimFilmstrip'
import { IDLE_TRIM, type TrimVisual } from './trimVisual'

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
 * Which recogniser owns the arena.
 *
 * `Gesture.Race` runs every recogniser's `onFinalize`, including the ones that
 * lost — a loser is finalised precisely *because* it lost. So a finalize that
 * clears shared state unconditionally destroys the winner's, and the ordering
 * makes it invisible: pinch's finalize lands between pan's `onBegin` and its
 * `onStart`, so the touch-down x and playhead recorded a moment earlier are
 * already gone by the time pan asks what it is.
 *
 * Ownership is explicit rather than inferred from the mode. Inferring it means
 * asking "is the arena in zoom" to decide whether pinch may clear it, which is
 * false for every touch pinch lost *and* for the window before any recogniser
 * has won at all.
 *
 * @experimental
 */
export type GestureOwner = 'none' | 'pan' | 'pinch'

/**
 * A trim handle, in the track's **content** coordinates.
 *
 * Not a time, and not a screen position. The renderer lays clips out in content
 * space with `centeredClipRect` and then slides the whole track with one
 * transform; a handle's screen position is therefore `contentX` minus that
 * transform, and nothing else. Storing the content x — from the very same
 * function the renderer called — means the hit test cannot drift from the
 * drawing, which is what a second, hand-written expression did.
 *
 * A time would have been re-derived into pixels twice, with two chances to
 * disagree about the half-viewport offset. A screen position would have been
 * stale the moment the track moved, which on the UI thread is every frame.
 *
 * @experimental
 */
export interface HandleAnchor {
  clipId: string
  edge: 'start' | 'end'
  /** Left edge in content space, as the renderer positioned it. */
  contentX: number
  width: number
  /**
   * The publication this entry belongs to, when the renderer stamped one.
   *
   * Zero for rects this hook computed itself. Comparing it against what the
   * renderer painted is how "the same entry" becomes checkable: equal
   * coordinates prove nothing about a shared source, and the whole question is
   * whether there is one.
   */
  seq?: number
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

/**
 * How far the track is slid, in pixels.
 *
 * The single expression shared by the renderer's transform and the hit test.
 * Written out rather than calling `usToPx` because it runs in a worklet, and a
 * `'worklet'` function from another package is not linked at the call site.
 *
 * @experimental
 */
export function trackTranslateX(playheadUs: Micros, pxPerSecond: number): number {
  'worklet'
  return (playheadUs * pxPerSecond) / 1_000_000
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
  context: Pick<GestureContext, 'pxPerSecond' | 'playheadUs'>,
): { x: number; width: number } {
  'worklet'
  return {
    x: handle.contentX - (context.playheadUs * context.pxPerSecond) / 1_000_000,
    width: handle.width,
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
  const translateX = (context.playheadUs * context.pxPerSecond) / 1_000_000
  for (let i = 0; i < context.handles.length; i += 1) {
    const handle = context.handles[i]!
    const left = handle.contentX - translateX
    if (context.x >= left && context.x < left + handle.width) {
      return { mode: 'trim', handle }
    }
  }
  return { mode: 'scrub', handle: null }
}

/**
 * Where a scrub has dragged to.
 *
 * One expression, used by the worklet that writes the playhead each frame, by
 * the throttled player seek and by the commit on release — so the line, the
 * picture and the store cannot end up at three different times. Inverted:
 * dragging the track right moves time back.
 *
 * @experimental
 */
export function scrubTimeAt(
  startPlayheadUs: Micros,
  translationX: number,
  pxPerSecond: number,
  durationUs: Micros,
): Micros {
  'worklet'
  const next = startPlayheadUs - (translationX * 1_000_000) / pxPerSecond
  if (!(next > 0)) return 0
  return next > durationUs ? durationUs : Math.round(next)
}

/**
 * Which handle a viewport x falls in, given the handles already in viewport space.
 *
 * The canonical comparison, exported so a test can state a case in the numbers a
 * reader sees on the overlay — `down 470` against `L[455..486]` — rather than in
 * content coordinates nobody can observe. `decideGesture` and the probe both
 * reduce to this.
 *
 * @experimental
 */
export function handleAtViewportX(
  x: number,
  rects: readonly { left: number; right: number; edge: 'start' | 'end' }[],
): 'start' | 'end' | null {
  'worklet'
  for (let i = 0; i < rects.length; i += 1) {
    const rect = rects[i]!
    if (x >= rect.left && x < rect.right) return rect.edge
  }
  return null
}

/**
 * The one coordinate space, named: **viewport dp, relative to the track view**.
 *
 * `event.x` is a view-local coordinate the recogniser derives, and on this view
 * it reports 0 — a finger at absolute 190 came through as local 0, so every
 * touch classified as though it had landed on the left edge. `absoluteX` is
 * reported reliably, so the local coordinate is derived from it and the view's
 * own measured origin instead.
 *
 * Both operands are React Native dp. Physical pixels never enter: an adb tap at
 * 470 physical is 179 dp on a 2.625-density screen, and mixing the two produces
 * a plausible number that is wrong by the density.
 *
 * The published handle rects are in this same space — content x minus the track
 * shift, which the renderer applies to the container the handles live in — so
 * the comparison is like for like.
 *
 * @experimental
 */
export function canonicalViewportX(absoluteX: number, viewOriginX: number): number {
  'worklet'
  return absoluteX - viewOriginX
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
  /** The recogniser entitled to mutate this. See {@link GestureOwner}. */
  owner: GestureOwner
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
  return {
    owner: 'none',
    mode: 'idle',
    locked: false,
    handle: null,
    pointers: 0,
    startX: 0,
    startPlayheadUs: 0,
  }
}

/** A finger went down. Nothing is decided yet — that needs movement. @experimental */
export function touchDown(state: ArenaState, context: GestureContext): ArenaState {
  'worklet'
  if (state.locked) return state
  return {
    // Pan writes the touch-down, so pan owns the arena until a recogniser wins.
    // Without an owner here the window between `onBegin` and `onStart` belongs
    // to nobody, and that is exactly where a loser's finalize lands.
    owner: 'pan',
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
      owner: 'pinch',
      mode: 'zoom',
      locked: true,
      handle: null,
      pointers: state.pointers,
      startX: state.startX,
      startPlayheadUs: state.startPlayheadUs,
    }
  }
  // Decided from the touch-down x, never the current one, and against the
  // playhead as it was at touch-down — which `startPlayheadUs` holds precisely
  // so a track that has since moved cannot change what the touch meant.
  let decided: GestureDecision = { mode: 'scrub', handle: null }
  const translateX = (state.startPlayheadUs * context.pxPerSecond) / 1_000_000
  for (let i = 0; i < context.handles.length; i += 1) {
    const handle = context.handles[i]!
    const left = handle.contentX - translateX
    if (state.startX >= left && state.startX < left + handle.width) {
      decided = { mode: 'trim', handle }
      break
    }
  }
  return {
    owner: 'pan',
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
    owner: state.owner,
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
    owner: state.owner,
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
  return {
    owner: 'none',
    mode: 'idle',
    locked: false,
    handle: null,
    pointers: 0,
    startX: 0,
    startPlayheadUs: 0,
  }
}

/**
 * Release the arena, but only if `owner` is the one holding it.
 *
 * A losing recogniser's finalize is a no-op. `Gesture.Race` finalises every
 * recogniser including the ones it rejected, so an unconditional release is a
 * loser destroying the winner's state — and because pinch is finalised between
 * pan's `onBegin` and `onStart`, what it destroys is the touch-down coordinate
 * that decides whether the gesture is a trim.
 *
 * @experimental
 */
export function releaseIfOwner(state: ArenaState, owner: GestureOwner): ArenaState {
  'worklet'
  if (state.owner !== owner) return state
  return releaseArena()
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

/**
 * What the arena saw at the last touch-down, for a development overlay.
 *
 * Written by the worklet at the moment of classification, from the very numbers
 * it classified with. A separate reconstruction on the JS side would be a third
 * expression for the same geometry, and the whole reason handle hit-testing went
 * wrong was having a second one.
 *
 * @experimental
 */
export interface GestureProbe {
  /** Viewport x of the touch, as the recogniser reported it. */
  downX: SharedValue<number>
  /** The same point in content space: `downX + translateX`. */
  downContentX: SharedValue<number>
  /** Track offset in force at touch-down. */
  translateX: SharedValue<number>
  /** Raw absolute x from the recogniser, before any view-local conversion. */
  absoluteX: SharedValue<number>
  /** The canonical viewport x the hit test compared. */
  hitX: SharedValue<number>
  /** Where the timeline's own origin sits, if the host reported one. */
  originX: SharedValue<number>
  /** Rises once per activation, so a stale probe is visible as such. */
  activations: SharedValue<number>
  /**
   * What the renderer published, and what the arena classified with — both, at
   * activation, from the entries themselves.
   *
   * `drawnSeq` and `arenaSeq` come from the same field of the same objects when
   * there is one source. A difference is the copy boundary, visible rather than
   * argued about.
   */
  drawnStart: SharedValue<{ left: number; right: number; seq: number }>
  arenaStart: SharedValue<{ left: number; right: number; seq: number }>
  drawnEnd: SharedValue<{ left: number; right: number; seq: number }>
  arenaEnd: SharedValue<{ left: number; right: number; seq: number }>
  /** Entries the arena and the renderer agree on, by identity. */
  identical: SharedValue<number>
  /**
   * The selected clip's handle rects **in viewport space**, left then right.
   *
   * The same space as {@link GestureProbe.downX}, and the same numbers the
   * classifier compared against — not content space. Reporting one in content
   * coordinates and the other in viewport coordinates made a touch that was
   * genuinely outside a handle look like a direct hit on its centre, and sent
   * the reader after a recogniser that was behaving correctly.
   */
  startHandle: SharedValue<{ left: number; right: number }>
  endHandle: SharedValue<{ left: number; right: number }>
  /** How many handles the arena had to test against. Zero means no selection. */
  handleCount: SharedValue<number>
  /** What the touch was classified as. */
  chosen: SharedValue<TimelineGestureMode>
}

/** @experimental */
export interface TimelineGestureOptions {
  /** Track width, for the viewport. */
  widthPx: number
  /** Horizontal scale. Pinch changes it through {@link TimelineGestureOptions.onZoom}. */
  pxPerSecond: number
  /**
   * The playhead, and its ownership.
   *
   * The whole hook rather than a bare shared value: a scrub has to *claim* the
   * playhead for the duration of the drag, or the clock's frame callback
   * overwrites every update from its stale anchor and the track snaps back on
   * release. See `useAnimatedPlayhead`.
   */
  playhead: AnimatedPlayhead
  /** Seek the player. Called on a throttle during a scrub, and once at the end. */
  onSeek?: (timeUs: Micros) => void
  /** Called once with the committed time when a scrub finishes. */
  onScrubEnd?: (timeUs: Micros) => void
  /** Called once when a scrub begins, so a host can pause. */
  onScrubStart?: () => void
  /** Called with a new scale during a pinch. Omit to leave zoom inert. */
  onZoom?: (pxPerSecond: number) => void
  /** Called when a tap changes the selection, so a host can reveal the clip rail. */
  onSelect?: (clipId: string | null) => void
  /**
   * The handle rects the timeline actually drew, in content coordinates.
   *
   * Pass `VideoCenteredTimeline`'s `handleRects` shared value. When present it
   * is used verbatim and nothing here recomputes a layout: two computations of
   * where a handle is can differ in viewport width or placement, and then the
   * hit target sits somewhere other than the yellow rectangle with neither side
   * obviously wrong.
   */
  drawnHandles?: SharedValue<DrawnHandle[]>
}

/** @experimental */
export interface TimelineGestures {
  /** Hand to a `<GestureDetector>`. */
  gesture: ComposedGesture
  /**
   * Attach to the **fixed** timeline viewport — the stationary arena bounds.
   *
   * Not the track, and not anything inside it. The track carries the scroll as a
   * transform, so a node within it has a `pageX` that moves with the content:
   * subtracting that from an absolute coordinate cancels the offset being
   * measured and lands the touch back at the handle it started from, whatever
   * the finger did. Measured it read the same number as the touch itself.
   *
   * The viewport's origin is a property of the layout, so it changes when the
   * layout changes and at no other time. Published handle rects are relative to
   * this same node.
   */
  viewportRef: AnimatedRef<View>
  /** What the touch is currently doing, readable from the UI thread. */
  mode: SharedValue<TimelineGestureMode>
  counters: GestureCounters
  /**
   * The in-flight trim, for the timeline to paint from.
   *
   * Pass to `<VideoCenteredTimeline trim={...} />`. While a drag runs this is
   * the only thing that changes: no store command, no React render, no
   * `runOnJS` on the movement path at all.
   */
  trim: SharedValue<TrimVisual>
  /**
   * The filmstrip prepared for the selected clip, or `null`.
   *
   * Prepared on selection and held while that clip stays selected, so starting
   * a drag decodes nothing. Never changes during a gesture.
   */
  trimStrip: TrimStrip | null
  /** Classification inputs from the last touch-down. Development only. */
  probe: GestureProbe
}

/** The frames a selected clip's trim will present from. @experimental */
export interface TrimStrip {
  clipId: string
  origin: FilmstripOrigin
}

/** @experimental */
export function useTimelineGestures(options: TimelineGestureOptions): TimelineGestures {
  const store = useVideoStore()
  const project = useVideoProject()
  const [selection, select] = useVideoSelection()

  const { playhead: clock, widthPx, pxPerSecond } = options
  const playhead = clock.value

  const placements = useMemo(() => layoutClips(project), [project])
  const durationUs = useMemo(() => projectDuration(project), [project])

  const held = clock.held
  const viewportRef = useAnimatedRef<View>()
  const arena = useSharedValue<ArenaState>(idleArena())
  const mode = useSharedValue<TimelineGestureMode>('idle')
  const lastSeekMs = useSharedValue(0)
  /*
    The whole of a trim drag, on the UI runtime.

    One shared value for the visual and one for the clamp, written by the
    gesture worklet and read by animated styles. Nothing here crosses to JS
    while the finger is down.
  */
  const trimVisual = useSharedValue<TrimVisual>(IDLE_TRIM)
  const trimBoundsPx = useSharedValue({ min: 0, max: 0 })
  const trimBaseUs = useSharedValue(0)
  const trimSpeed = useSharedValue(1)
  const trimAnchorInUs = useSharedValue(0)
  const trimReady = useRef<{
    clip: VideoClip
    index: number
    speed: number
    durationUs: number
    bounds: { start: { min: number; max: number }; end: { min: number; max: number } }
  } | null>(null)

  /*
    The trim filmstrip is prepared when a clip is selected, not when a drag
    starts.

    Measured: mounting the wider strip at touch-down cost a missed vsync and
    pushed trim p99 to 15 ms against an 11-13 ms band — the decode landed inside
    the gesture, which is the one place it must not. Selecting a clip is not
    frame-critical, so the work moves there and a drag then only writes shared
    values.

    Identity includes the source window, so a committed trim re-prepares once on
    the render that follows it, and never during a drag: the model cannot change
    while one is running.
  */
  const selectedClip = useMemo(
    () => (selection.length === 1 ? project.clips.find((c) => c.id === selection[0]) : undefined),
    [project.clips, selection],
  )
  const stripKey = selectedClip
    ? `${selectedClip.id}:${selectedClip.sourceIn}:${selectedClip.sourceOut}:${selectedClip.speed}`
    : null
  const [trimStrip, setTrimStrip] = useState<TrimStrip | null>(null)
  useEffect(() => {
    if (!selectedClip) {
      // Released with the selection: one clip's worth of frames is the whole
      // cache, and nothing keeps it alive once its clip is no longer selected.
      trimReady.current = null
      setTrimStrip(null)
      return
    }
    /*
      The anchor and both edges' clamps, precomputed with the strip.

      `startTrim` used to read the store, find the clip and derive the bounds at
      touch-down — JS-thread work at the exact moment the gesture begins.
      Measured: a trim occasionally missed a vsync where a scrub never did, and
      it did so even for a drag that committed nothing, so it was entry work
      rather than the commit. Selecting a clip is not frame-critical, so it
      happens here and touch-down only writes shared values.
    */
    const speed = selectedClip.speed > 0 ? selectedClip.speed : 1
    const boundsFor = (edge: 'start' | 'end') => {
      const bounds = trimBounds(selectedClip, edge)
      const anchorUs = edge === 'start' ? selectedClip.sourceIn : selectedClip.sourceOut
      const toPx = (us: number) => ((us - anchorUs) / speed / 1_000_000) * pxPerSecond
      return { min: toPx(bounds.lo), max: toPx(bounds.hi) }
    }
    trimReady.current = {
      clip: selectedClip,
      index: project.clips.findIndex((c) => c.id === selectedClip.id),
      speed,
      durationUs: clipDuration(selectedClip),
      bounds: { start: boundsFor('start'), end: boundsFor('end') },
    }
    setTrimStrip({
      clipId: selectedClip.id,
      origin: {
        ...filmstripRange(selectedClip, 'start', widthPx, pxPerSecond),
        speed: selectedClip.speed > 0 ? selectedClip.speed : 1,
        pxPerSecond,
      },
    })
    // `stripKey` is the identity; the clip object itself changes on every
    // render of a new project reference.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stripKey, widthPx, pxPerSecond])
  const lastTrimSeekMs = useSharedValue(0)
  const trimSession = useMemo(() => createTrimSession(store), [store])
  const pinchBase = useSharedValue(pxPerSecond)

  /**
   * The scrub's origin, captured when the drag *activates*.
   *
   * Two numbers, and both matter. The playhead is read from the shared value
   * that rendered the line — not a render-time prop, which lags, and not a
   * closure captured when the gesture was built, which is older still. The
   * translation is captured with it because Pan reports its total travel
   * including the slop already crossed; measuring from zero would double-count
   * that first eight dp.
   *
   * Every update is then origin + delta. Not previous + delta: applying each
   * frame to the last result accumulates rounding and drifts away from the
   * finger, and a second gesture that measured from anywhere but the current
   * playhead would restart from wherever the first one began.
   */
  const scrubOriginUs = useSharedValue(0)
  const scrubOriginTranslation = useSharedValue(0)

  const probeDownX = useSharedValue(0)
  const probeDownContentX = useSharedValue(0)
  const probeTranslateX = useSharedValue(0)
  const probeAbsoluteX = useSharedValue(0)
  const probeHitX = useSharedValue(0)
  const probeOriginX = useSharedValue(0)
  const probeActivations = useSharedValue(0)
  const probeDrawnStart = useSharedValue({ left: 0, right: 0, seq: 0 })
  const probeArenaStart = useSharedValue({ left: 0, right: 0, seq: 0 })
  const probeDrawnEnd = useSharedValue({ left: 0, right: 0, seq: 0 })
  const probeArenaEnd = useSharedValue({ left: 0, right: 0, seq: 0 })
  const probeIdentical = useSharedValue(0)
  const probeStartHandle = useSharedValue({ left: 0, right: 0 })
  const probeEndHandle = useSharedValue({ left: 0, right: 0 })
  const probeHandleCount = useSharedValue(0)
  const probeChosen = useSharedValue<TimelineGestureMode>('idle')

  const taps = useSharedValue(0)
  const scrubStarts = useSharedValue(0)
  const scrubEnds = useSharedValue(0)
  const trimStarts = useSharedValue(0)
  const trimEnds = useSharedValue(0)
  const pinchStarts = useSharedValue(0)
  const pinchEnds = useSharedValue(0)
  const unrecognised = useSharedValue(0)
  const probe: GestureProbe = {
    downX: probeDownX,
    downContentX: probeDownContentX,
    translateX: probeTranslateX,
    absoluteX: probeAbsoluteX,
    hitX: probeHitX,
    originX: probeOriginX,
    activations: probeActivations,
    drawnStart: probeDrawnStart,
    arenaStart: probeArenaStart,
    drawnEnd: probeDrawnEnd,
    arenaEnd: probeArenaEnd,
    identical: probeIdentical,
    startHandle: probeStartHandle,
    endHandle: probeEndHandle,
    handleCount: probeHandleCount,
    chosen: probeChosen,
  }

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
  const computedHandles = useSharedValue<DrawnHandle[]>([])
  /**
   * The rects the renderer drew, when it published them; ours otherwise.
   *
   * Reading the drawn ones is the point: a recomputed layout is a second
   * opinion, and the two only have to disagree by a few pixels for a drag from
   * the visible centre of a handle to miss it.
   */
  /**
   * The published array, named so the memo below can depend on it.
   *
   * `options` is a fresh object every render, so depending on `options.x`
   * silences nothing and rebuilds nothing; the value has to be lifted out.
   */
  const publishedHandles = options.drawnHandles
  const handles = publishedHandles ?? computedHandles
  useEffect(() => {
    // `centeredClipRect` with `scrollPx: 0` is exactly what the renderer calls,
    // and the handles are drawn at `rect.x - TRIM_HANDLE_WIDTH` and
    // `rect.x + rect.width`. Reusing the function rather than restating it is
    // the point: the hit test and the drawing cannot disagree about the
    // half-viewport offset if only one of them computes it.
    const view = { pxPerSecond, widthPx, scrollPx: 0 }
    if (publishedHandles) return
    computedHandles.value = placements
      .filter((placement) => selection.includes(placement.clip.id))
      .flatMap((placement) => {
        const rect = centeredClipRect(placement, view)
        // The same offset the renderer paints with, from the same function.
        return (['start', 'end'] as const).map((edge) => ({
          clipId: placement.clip.id,
          edge,
          seq: 0,
          ...trimHandleContentX(rect, edge),
        }))
      })
  }, [placements, selection, computedHandles, pxPerSecond, widthPx, publishedHandles])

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

  const trimOrigin = useRef<{ clip: VideoClip; edge: 'start' | 'end' } | null>(null)

  /*
    An unmount mid-drag discards the draft, and that is the whole of it.

    There used to be a history batch here, because the drag edited the project on
    every movement and those edits had to be collapsed into one entry and rolled
    back if the gesture never finished. A drag no longer edits anything until it
    is released, so there is nothing to collapse and nothing to roll back — the
    batch machinery was bookkeeping for a problem that has been removed.
  */
  useEffect(() => () => trimSession.cancel(), [trimSession])

  const seekPlayer = useCallback((timeUs: number) => {
    callbacks.current.onSeek?.(timeUs)
  }, [])

  const beginScrub = useCallback(() => {
    // Measured on the reference: touching the track pauses, and release does not
    // resume. Resuming would fight someone scrubbing to look at a frame.
    callbacks.current.onScrubStart?.()
  }, [])

  /**
   * One commit, from one value.
   *
   * `timeUs` is whatever the scrub worklet last wrote — the canonical scrub
   * value. It goes to the store's playhead (which is not undoable), to the
   * player, and back to the clock, which re-anchors and releases ownership. All
   * three therefore agree by construction rather than by three separate
   * roundings of the same drag.
   *
   * Ownership is released *last*. Releasing first would let one frame render
   * from the pre-scrub anchor, which is the snap-back this replaced.
   */
  const endScrub = useCallback(
    (timeUs: number) => {
      const target = clampMicros(
        Math.round(timeUs),
        0,
        projectDuration(store.getState().project),
      )
      store.seek(target)
      callbacks.current.onSeek?.(target)
      callbacks.current.onScrubEnd?.(target)
      clock.set(target)
    },
    [store, clock],
  )

  const startTrim = useCallback(
    (clipId: string, edge: 'start' | 'end') => {
      const ready = trimReady.current
      // Prepared when the clip was selected. A handle can only belong to the
      // selection, so a mismatch means the publication was stale and the drag
      // must not open at all.
      if (!ready || ready.clip.id !== clipId) return
      const clip = ready.clip
      trimOrigin.current = { clip, edge }
      if (!trimSession.beginWith(clip, edge, pxPerSecond)) return
      trimBoundsPx.value = ready.bounds[edge]
      trimBaseUs.value = ready.durationUs
      trimSpeed.value = ready.speed
      trimAnchorInUs.value = clip.sourceIn
      trimVisual.value = {
        active: true,
        sourceInUs: clip.sourceIn,
        clipId,
        index: ready.index,
        edge,
        deltaPx: 0,
        durationUs: ready.durationUs,
      }
    },
    [
      pxPerSecond,
      trimSession,
      trimBoundsPx,
      trimBaseUs,
      trimSpeed,
      trimAnchorInUs,
      trimVisual,
    ],
  )

  /**
   * The preview seek during a trim, and nothing else.
   *
   * Explicitly separate from the draft geometry and explicitly throttled.
   * Drawing a handle is cheap and must happen every frame; decoding a frame is
   * not and cannot, and throttling them together is what makes a handle step
   * visibly.
   */
  const seekTrimPreview = useCallback(
    (clipId: string, edge: 'start' | 'end', deltaPx: number, currentScale: number) => {
      const origin = trimOrigin.current
      if (!origin || origin.clip.id !== clipId) return
      const clip = origin.clip
      const speed = clip.speed > 0 ? clip.speed : 1
      const deltaUs = Math.round((deltaPx / currentScale) * 1_000_000 * speed)
      void deltaUs
      // Where the edited edge sits on the timeline, for the player only. The
      // model is not consulted and not changed.
      let cursor = 0
      for (const c of store.getState().project.clips) {
        if (c.id === clipId) break
        cursor += clipDuration(c)
      }
      const draft = trimSession.draft
      const at = edge === 'start' ? cursor : cursor + (draft ? draft.durationUs : clipDuration(clip))
      callbacks.current.onSeek?.(clampMicros(Math.round(at), 0, projectDuration(store.getState().project)))
    },
    [store, trimSession],
  )

  const endTrim = useCallback(
    (clipId: string, edge: 'start' | 'end', cancelled: boolean, deltaPx: number) => {
      // The final draft, computed once from the same anchor every frame used.
      if (!cancelled) trimSession.move(deltaPx)
      if (cancelled) trimSession.cancel()
      else trimSession.commit()
      trimVisual.value = IDLE_TRIM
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
          callbacks.current.onSeek?.(target)
          // Through the clock, not straight into the shared value: a bare write
          // is overwritten by the next frame callback from the old anchor.
          clock.set(target)
          return
        }
        cursor += span
      }
    },
    [store, clock, trimSession, trimVisual],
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
        const measured = measure(viewportRef)
        runOnJS(tapAt)(
          canonicalViewportX(event.absoluteX, measured ? measured.pageX : 0),
          playhead.value,
        )
      })

    const pan = Gesture.Pan()
      // The slop threshold, told to the recogniser rather than re-derived from
      // coordinates on every move. Below it the touch is still a tap.
      .minDistance(TOUCH_SLOP)
      .onBegin((event) => {
        'worklet'
        // Measured on the UI runtime, at the moment of the touch: the track's
        // origin moves with the layout, and a value captured at render time
        // would be stale after a rotation or a keyboard.
        // The fixed viewport, never the translated track.
        const measured = measure(viewportRef)
        const originX = measured ? measured.pageX : 0
        const viewportX = canonicalViewportX(event.absoluteX, originX)
        probeAbsoluteX.value = event.absoluteX
        probeOriginX.value = originX
        probeHitX.value = viewportX
        arena.value = touchDown(idleArena(), {
          x: viewportX,
          widthPx: width.value,
          pxPerSecond: scale.value,
          playheadUs: playhead.value,
          handles: handles.value,
        })
      })
      .onStart((event) => {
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

        // The origin, from the shared value that drew the line, at the instant
        // the drag became a drag.
        scrubOriginUs.value = playhead.value
        scrubOriginTranslation.value = event.translationX

        // The classification's own inputs, recorded at activation from the
        // values it classified with — not reconstructed afterwards, and not
        // cleared on release, so the last completed gesture stays readable.
        const shift = (arena.value.startPlayheadUs * scale.value) / 1_000_000
        probeActivations.value += 1
        probeDownX.value = arena.value.startX
        probeHitX.value = arena.value.startX
        probeTranslateX.value = shift
        probeDownContentX.value = arena.value.startX + shift
        probeHandleCount.value = handles.value.length
        // Viewport space, through the same shift the classifier used, so the
        // overlay and the decision cannot disagree about where a handle is.
        //
        // Selected by **edge**, not by array position. Index order is an
        // assumption the publisher could break silently, and the failure mode is
        // an overlay confidently mislabelling which handle is which — which is
        // the least useful thing a diagnostic can do.
        let startRect = { left: 0, right: 0 }
        let endRect = { left: 0, right: 0 }
        for (let i = 0; i < handles.value.length; i += 1) {
          const handle = handles.value[i]!
          const rect = {
            left: handle.contentX - shift,
            right: handle.contentX - shift + handle.width,
          }
          if (handle.edge === 'start') startRect = rect
          else endRect = rect
        }
        probeStartHandle.value = startRect
        probeEndHandle.value = endRect

        // Both sides, recorded from the entries themselves at the moment of
        // classification. `drawn` is what the renderer published; `arena` is what
        // this hook classified with. When there is one source they are the same
        // objects and every field below matches, including the sequence.
        const published = publishedHandles ? publishedHandles.value : []
        let identical = 0
        for (let i = 0; i < handles.value.length; i += 1) {
          const used = handles.value[i]!
          for (let j = 0; j < published.length; j += 1) {
            if (published[j] === used) identical += 1
          }
        }
        probeIdentical.value = identical

        for (let i = 0; i < published.length; i += 1) {
          const handle = published[i]!
          const rect = {
            left: handle.contentX - shift,
            right: handle.contentX - shift + handle.width,
            seq: handle.seq ? handle.seq : 0,
          }
          if (handle.edge === 'start') probeDrawnStart.value = rect
          else probeDrawnEnd.value = rect
        }
        for (let i = 0; i < handles.value.length; i += 1) {
          const handle = handles.value[i]!
          const rect = {
            left: handle.contentX - shift,
            right: handle.contentX - shift + handle.width,
            seq: handle.seq ? handle.seq : 0,
          }
          if (handle.edge === 'start') probeArenaStart.value = rect
          else probeArenaEnd.value = rect
        }
        probeChosen.value = next.mode

        if (next.mode === 'scrub') {
          // Claimed here, on the UI thread, in the same frame the first update
          // will write. A `runOnJS` hop would let the clock win a frame or two
          // of the drag, which reads as the track refusing to move.
          held.value = true
          scrubStarts.value += 1
          runOnJS(beginScrub)()
        } else if (next.mode === 'trim' && next.handle) {
          trimStarts.value += 1
          runOnJS(startTrim)(next.handle.clipId, next.handle.edge)
        }
      })
      .onUpdate((event) => {
        'worklet'
        const state = arena.value
        if (state.mode === 'scrub') {
          // The canonical scrub value: this expression, and nothing else,
          // decides where the line, the player and the store end up.
          const next = scrubTimeAt(
            scrubOriginUs.value,
            event.translationX - scrubOriginTranslation.value,
            scale.value,
            duration.value,
          )
          // Written every update, on the UI thread — the track moves with the
          // finger rather than with the ten-hertz sampler.
          held.value = true
          playhead.value = next

          const now = Date.now()
          if (now - lastSeekMs.value >= SEEK_INTERVAL_MS) {
            lastSeekMs.value = now
            runOnJS(seekPlayer)(Math.round(next))
          }
          return
        }
        if (state.mode === 'trim' && state.handle) {
          /*
            The entire movement path: two shared-value writes.

            No `runOnJS`, no store command, no React render. The clamp is the
            pixel range computed at touch-down, so the draft cannot leave the
            source or fall under the minimum length even though nothing here
            knows what those are.
          */
          const bounds = trimBoundsPx.value
          const deltaPx = Math.min(bounds.max, Math.max(bounds.min, event.translationX))
          const current = trimVisual.value
          if (!current.active) return
          const speed = trimSpeed.value > 0 ? trimSpeed.value : 1
          trimVisual.value = {
            ...current,
            deltaPx,
            // Source time, from the same clamped delta the geometry uses.
            sourceInUs:
              current.edge === 'start'
                ? trimAnchorInUs.value + (deltaPx / scale.value) * 1_000_000 * speed
                : trimAnchorInUs.value,
            durationUs: Math.max(
              0,
              Math.round(
                trimBaseUs.value +
                  ((current.edge === 'end' ? deltaPx : -deltaPx) / scale.value) * 1_000_000,
              ),
            ),
          }

          // The preview alone is throttled, and separately: the geometry above
          // has already moved this frame.
          const now = Date.now()
          if (now - lastTrimSeekMs.value >= SEEK_INTERVAL_MS) {
            lastTrimSeekMs.value = now
            runOnJS(seekTrimPreview)(
              state.handle.clipId,
              state.handle.edge,
              deltaPx,
              scale.value,
            )
          }
        }
      })
      .onFinalize((_event, success) => {
        'worklet'
        const state = arena.value
        // A pan that lost the race is finalised too. It must touch nothing:
        // the winner's state is in here.
        if (state.owner !== 'pan') return
        if (state.mode === 'scrub') {
          scrubEnds.value += 1
          // The last value the drag wrote. `endScrub` releases ownership after
          // it has re-anchored, so no frame renders from the pre-scrub anchor.
          runOnJS(endScrub)(playhead.value)
        } else if (state.mode === 'trim' && state.handle) {
          trimEnds.value += 1
          // A gesture that did not succeed was interrupted — a call arriving, a
          // navigation. Rolling the batch back is the same as Cancel, and better
          // than leaving half a drag in the history.
          runOnJS(endTrim)(
            state.handle.clipId,
            state.handle.edge,
            success !== true,
            trimVisual.value.deltaPx,
          )
        } else {
          unrecognised.value += 1
        }
        arena.value = releaseIfOwner(arena.value, 'pan')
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
        // The defect this replaced. Pinch loses the race on every single-finger
        // touch and is finalised anyway — between pan's `onBegin` and its
        // `onStart` — so clearing here wiped the touch-down x and playhead pan
        // had just recorded. Pan then classified from a zeroed arena, which is
        // a scrub for any touch not on the very left edge.
        if (arena.value.owner !== 'pinch') return
        pinchEnds.value += 1
        arena.value = releaseIfOwner(arena.value, 'pinch')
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
    seekTrimPreview,
    endTrim,
    trimVisual,
    trimBoundsPx,
    trimBaseUs,
    trimSpeed,
    trimAnchorInUs,
    lastTrimSeekMs,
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
    viewportRef,
    probeAbsoluteX,
    probeActivations,
    probeHitX,
    probeOriginX,
    probeDrawnStart,
    probeArenaStart,
    probeDrawnEnd,
    probeArenaEnd,
    probeIdentical,
    publishedHandles,
    taps,
    scrubStarts,
    scrubEnds,
    trimStarts,
    trimEnds,
    pinchStarts,
    pinchEnds,
    unrecognised,
    held,
    scrubOriginUs,
    scrubOriginTranslation,
    probeDownX,
    probeDownContentX,
    probeTranslateX,
    probeStartHandle,
    probeEndHandle,
    probeHandleCount,
    probeChosen,
  ])

  return { gesture, mode, counters, probe, viewportRef, trim: trimVisual, trimStrip }
}
