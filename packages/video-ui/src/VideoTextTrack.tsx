import React, { useMemo } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { Gesture, GestureDetector } from 'react-native-gesture-handler'
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  type SharedValue,
} from 'react-native-reanimated'
/*
  Imported for the JS runtime only.

  None of these may be called from a worklet: a `'worklet'` function from
  another package is not linked at the call site, and the call throws
  `TypeError: Object is not a function` on the UI thread — which Reanimated
  turns into a fatal `CppException`, not a caught error. Measured: dragging a
  bar killed the process. `trackTranslateX` carries the same warning in its own
  comment, and is defined in this package for exactly that reason.
*/
import {
  assignOverlayLanes,
  commitOverlaySpan,
  formatMicros,
  moveOverlaySpan,
  overlayLaneCount,
  trimOverlayEnd,
  trimOverlayStart,
  type VideoOverlay,
  type VideoProject,
} from '@pictor-sdk/video-core'
import { textTrackIntentAt, type TextTrackIntent } from './textTrackSession'
import { textBarRects, type TextBarRect } from './textTrackGeometry'
import { trackTranslateX } from './useTimelineGestures'
import { TYPE } from './tokens'
import type { TimelineTheme } from './components'

/**
 * The text overlay track: one bar per overlay, on the timeline's own scale.
 *
 * ## One transform, however many bars
 *
 * The whole track is slid by a single `useAnimatedStyle` on the parent, exactly
 * as the clip track is. Bars are laid out in content space — pixels from
 * timeline zero — and know nothing about the playhead.
 *
 * The tempting alternative gives each bar its own animated style reading the
 * live playhead. That is the shape the O(1) refactor deleted from the clip
 * track, where it cost an animated hook per clip and made scrolling scale with
 * the project. It is not being reintroduced on a second track.
 *
 * The single exception is the bar currently being retimed, which owns one
 * animated style for its draft — the same exception `ActiveClip` makes, and for
 * the same reason: only one thing is under a finger at a time, so it is O(1).
 *
 * ## Lanes are computed, not painted
 *
 * Overlapping overlays are stacked by {@link assignOverlayLanes}, a rule over
 * the spans alone. Selection never depends on which bar was painted last: an
 * undo or a reload can reorder `project.overlays` without changing what is
 * drawn, and paint order would silently change which bar a finger is on.
 *
 * @experimental
 */

/**
 * A live retime, in **pixels**.
 *
 * Deliberately not a span. Turning a drag into a start and a duration means
 * applying the timing rules, and those live in `@pictor-sdk/video-core` where the
 * reducer's clamps are — a package whose worklets this one cannot call. So the
 * UI runtime carries the one thing it can compute alone, the finger's
 * displacement, and the span is derived once on the JS runtime when the
 * gesture ends.
 *
 * @experimental
 */
export interface TextTrackDraft {
  overlayId: string
  kind: 'move' | 'trim'
  edge: 'start' | 'end' | null
  deltaPx: number
}

/** @experimental */
export interface VideoTextTrackProps {
  project: VideoProject
  theme: TimelineTheme
  pxPerSecond: number
  /** The live playhead, for the parent transform. */
  playheadUs?: SharedValue<number>
  /** Shared with preview selection — one selected overlay, not two. */
  selectedId: string | null
  /** A live retime, drawn on the dragged bar only. */
  draft?: SharedValue<TextTrackDraft | null>
  /** The row the track is given. Lanes divide it. */
  height: number
  /**
   * The track's on-screen width, for the centred timeline's leading pad.
   *
   * `centeredClipRect` places a clip at `widthPx / 2 + usToPx(start)`: the
   * playhead sits at the centre of the viewport, so timeline zero is half a
   * screen in. A track that placed content at `usToPx(start)` alone would draw
   * every bar half a viewport to the left of the video it annotates — correct
   * relative to itself, and wrong against everything else.
   */
  viewportWidth: number
  onSelect(overlayId: string): void
  onEdit(overlayId: string): void
  /** Deterministic timing actions, so dragging is not the only path. */
  onNudge?(overlayId: string, action: TextBarAction): void
  /** One command on release, only when the retime changed something. */
  onCommitSpan?(overlayId: string, span: { start: number; duration: number }): void
  /** The text a bar is labelled with. */
  labelOf(overlayId: string): string
  /** Overlay kinds shown on this track. Defaults to captions only. */
  types?: readonly string[]
  /** Accessible name for the track. */
  trackLabel?: string
}

/**
 * Adjustment actions offered on every bar.
 *
 * Present because a drag is not a timing path everyone has. Each is an exact,
 * repeatable step rather than a gesture that lands wherever a finger left it,
 * which also makes them the only way to set a boundary precisely.
 *
 * @experimental
 */
export type TextBarAction =
  | 'move-earlier'
  | 'move-later'
  | 'start-earlier'
  | 'start-later'
  | 'end-earlier'
  | 'end-later'
  | 'duplicate'
  | 'delete'
  | 'edit'

/** The step those actions take. @experimental */
export const TEXT_NUDGE_US = 100_000

const ACTION_LABELS: Record<TextBarAction, string> = {
  'move-earlier': 'Move earlier',
  'move-later': 'Move later',
  'start-earlier': 'Start earlier',
  'start-later': 'Start later',
  'end-earlier': 'End earlier',
  'end-later': 'End later',
  duplicate: 'Duplicate',
  delete: 'Delete',
  edit: 'Edit text',
}

const ACTIONS: readonly TextBarAction[] = [
  'move-earlier',
  'move-later',
  'start-earlier',
  'start-later',
  'end-earlier',
  'end-later',
  'duplicate',
  'delete',
  'edit',
]

/** @experimental */
export function VideoTextTrack(props: VideoTextTrackProps) {
  const { project, pxPerSecond, theme } = props

  const shownTypes = props.types ?? ['text']
  const lanes = useMemo(
    () =>
      assignOverlayLanes(
        project.overlays.filter((overlay) => shownTypes.includes(overlay.type)),
      ),
    // The array is rebuilt by the caller only when its contents change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [project.overlays, shownTypes.join('|')],
  )
  const bars = useMemo(() => textBarRects(lanes, pxPerSecond), [lanes, pxPerSecond])
  const laneCount = overlayLaneCount(lanes)
  /*
    Lanes divide the row rather than extending it.

    The reserved row is what the shell measured, and a track that grew past it
    would overlap the tool rail — or, as measured, be pushed off the screen
    entirely while remaining in the accessibility tree.
  */
  const laneHeight = props.height / Math.max(1, laneCount)
  // The same leading pad the clip track uses, from the same rule.
  const leadingPad = props.viewportWidth / 2
  /*
    The slider's own width: the whole timeline, plus the pad at each end.

    Every bar must lie inside its parent or the track's `overflow: hidden`
    culls it once it scrolls — see `TrackSlider`.
  */
  const contentWidth = useMemo(() => {
    let end = 0
    for (const l of lanes) if (l.endUs > end) end = l.endUs
    return leadingPad * 2 + (end * pxPerSecond) / 1_000_000
  }, [lanes, leadingPad, pxPerSecond])

  const overlayById = useMemo(() => {
    const map = new Map<string, VideoOverlay>()
    for (const o of project.overlays) map.set(o.id, o)
    return map
  }, [project.overlays])

  /*
    One detector for the whole track, deciding once at touch-down.

    A detector per bar would scale with the project — the shape the clip track's
    O(1) refactor removed — and re-deciding mid-drag would change what a moving
    finger was doing.
  */
  const intent = useSharedValue<TextTrackIntent>({ kind: 'none' })
  const draft = props.draft
  const playheadUs = props.playheadUs
  const selectedId = props.selectedId
  const onCommitSpan = props.onCommitSpan

  /** Committed spans, by id — the anchor every drag is measured from. */
  const spanOf = useMemo(() => {
    const map: Record<string, { start: number; duration: number }> = {}
    for (const o of project.overlays) {
      if (!shownTypes.includes(o.type)) continue
      map[o.id] = { start: o.start, duration: o.duration }
    }
    return map
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.overlays, shownTypes.join('|')])

  /**
   * Turn the finger's displacement into one command, on the JS runtime.
   *
   * Every timing rule is applied here — this is the only place that knows what
   * a drag *means*, and it is deliberately not on the UI thread. The clamps and
   * the no-op decision come from `@pictor-sdk/video-core`, so a nudge action and a
   * drag cannot disagree about where a boundary is.
   */
  const settle = (overlayId: string, kind: 'move' | 'trim', edge: string, deltaPx: number) => {
    const anchorSpan = spanOf[overlayId]
    if (!anchorSpan || !(pxPerSecond > 0)) return
    const deltaUs = Math.round((deltaPx / pxPerSecond) * 1_000_000)
    const next =
      kind === 'move'
        ? moveOverlaySpan(anchorSpan as never, anchorSpan.start + deltaUs)
        : edge === 'start'
          ? trimOverlayStart(anchorSpan as never, anchorSpan.start + deltaUs)
          : trimOverlayEnd(
              anchorSpan as never,
              anchorSpan.start + anchorSpan.duration + deltaUs,
            )
    // Cancellation, a reversal to the anchor and a clamp already in force all
    // come back null, and dispatch nothing.
    const committed = commitOverlaySpan({ anchor: anchorSpan as never, draft: next })
    if (committed === null) return
    onCommitSpan?.(overlayId, { start: committed.start, duration: committed.duration })
  }

  const retime = Gesture.Pan()
    .onBegin((event) => {
      'worklet'
      // Content space: the track is slid by the parent and padded by half the
      // viewport, so both are removed before asking which bar this is.
      const scroll = playheadUs ? trackTranslateX(playheadUs.value as never, pxPerSecond) : 0
      const decided = textTrackIntentAt(
        bars,
        event.x + scroll - leadingPad,
        event.y,
        laneHeight,
        { selectedId },
      )
      intent.value = decided
      if (draft && decided.kind !== 'none') {
        draft.value = {
          overlayId: decided.overlayId,
          kind: decided.kind,
          edge: decided.kind === 'trim' ? decided.edge : null,
          deltaPx: 0,
        }
      }
    })
    .onUpdate((event) => {
      'worklet'
      const current = intent.value
      if (current.kind === 'none' || !draft) return
      draft.value = {
        overlayId: current.overlayId,
        kind: current.kind,
        edge: current.kind === 'trim' ? current.edge : null,
        deltaPx: event.translationX,
      }
    })
    .onEnd((event) => {
      'worklet'
      const current = intent.value
      intent.value = { kind: 'none' }
      if (draft) draft.value = null
      if (current.kind === 'none') return
      runOnJS(settle)(
        current.overlayId,
        current.kind,
        current.kind === 'trim' ? current.edge : '',
        event.translationX,
      )
    })
    .onFinalize((_event, success) => {
      'worklet'
      // Cancelled or interrupted: drop the draft and say nothing.
      if (!success) {
        intent.value = { kind: 'none' }
        if (draft) draft.value = null
      }
    })

  return (
    <GestureDetector gesture={retime}>
    <View
      style={[styles.track, { height: props.height }]}
      accessibilityLabel={props.trackLabel ?? "Text track"}
      collapsable={false}
    >
      <TrackSlider
        playheadUs={props.playheadUs}
        pxPerSecond={pxPerSecond}
        contentWidth={contentWidth}
      >
        {bars.map((bar) => {
          const overlay = overlayById.get(bar.overlayId)
          if (!overlay) return null
          return (
            <TextBar
              key={bar.overlayId}
              bar={bar}
              leadingPad={leadingPad}
              overlay={overlay}
              theme={theme}
              laneHeight={laneHeight}
              pxPerSecond={pxPerSecond}
              selected={bar.overlayId === props.selectedId}
              draft={props.draft}
              label={props.labelOf(bar.overlayId)}
              onSelect={props.onSelect}
              onEdit={props.onEdit}
              onNudge={props.onNudge}
            />
          )
        })}
      </TrackSlider>
    </View>
    </GestureDetector>
  )
}

/**
 * The one animated transform the whole track rides on.
 *
 * `trackTranslateX`, the same call the clip track and the ruler make — two
 * copies of one expression is how a bar ends up a pixel away from the clip
 * boundary it is supposed to line up with.
 */
function TrackSlider(props: {
  playheadUs?: SharedValue<number>
  pxPerSecond: number
  /**
   * How wide the slider's own content is.
   *
   * **Not `absoluteFill`.** A slider sized to the viewport lays its bars out at
   * `left` values well beyond its own width — an overlay eight seconds in sits
   * past the right edge of a one-screen-wide box — and the track clips to its
   * bounds, so those bars are culled the moment scrolling would have brought
   * them into view. Measured: the two acceptance overlays drew at a playhead of
   * 9.7 s and vanished at 11.5 s, with no error and nothing in the
   * accessibility tree to explain it.
   *
   * Sizing the slider to the whole timeline keeps every bar inside its parent,
   * and the transform then moves the content rather than deciding what exists.
   */
  contentWidth: number
  children: React.ReactNode
}) {
  const { playheadUs, pxPerSecond } = props
  const style = useAnimatedStyle(() => {
    if (!playheadUs) return { transform: [{ translateX: 0 }] }
    return { transform: [{ translateX: -trackTranslateX(playheadUs.value as never, pxPerSecond) }] }
  }, [pxPerSecond])

  const box = { position: 'absolute' as const, left: 0, top: 0, bottom: 0, width: props.contentWidth }

  if (!playheadUs) {
    return (
      <View style={box} pointerEvents="box-none">
        {props.children}
      </View>
    )
  }
  return (
    <Animated.View style={[box, style]} pointerEvents="box-none">
      {props.children}
    </Animated.View>
  )
}

/**
 * One bar.
 *
 * Static unless it is the one being dragged. `useAnimatedStyle` is called
 * unconditionally — hooks cannot be conditional — but its body returns the
 * identity transform for every bar that is not the draft's subject, so the
 * cost of a non-dragged bar is one comparison per frame and no layout.
 */
function TextBar(props: {
  bar: TextBarRect
  leadingPad: number
  overlay: VideoOverlay
  theme: TimelineTheme
  laneHeight: number
  pxPerSecond: number
  selected: boolean
  draft?: SharedValue<TextTrackDraft | null>
  label: string
  onSelect(id: string): void
  onEdit(id: string): void
  onNudge?(id: string, action: TextBarAction): void
}) {
  const { bar, overlay, theme, draft } = props
  const id = bar.overlayId

  const style = useAnimatedStyle(() => {
    const live = draft ? draft.value : null
    // Every bar but the dragged one takes this branch: no shift, no resize.
    if (!live || live.overlayId !== id) {
      return { transform: [{ translateX: 0 }], width: bar.width }
    }
    /*
      Presentation only, straight from the finger.

      The document's answer is computed on the JS runtime when the gesture
      ends — this is what the bar looks like while it is being dragged, and it
      deliberately applies no timing rule. Duplicating the clamps here to make
      the preview exact would be two implementations of one rule, and the one
      on this thread cannot call the real one.

      The bar may therefore overshoot a boundary by the width of the overshoot
      until release, when it settles to the clamped span.
    */
    const d = live.deltaPx
    if (live.kind === 'move') {
      return { transform: [{ translateX: d }], width: bar.width }
    }
    if (live.edge === 'start') {
      // The start edge moves and the end stays: shift and shrink together, or
      // the far edge visibly drifts.
      return { transform: [{ translateX: d }], width: Math.max(1, bar.width - d) }
    }
    return { transform: [{ translateX: 0 }], width: Math.max(1, bar.width + d) }
  }, [id, bar.width])

  const startLabel = formatMicros(overlay.start as never)
  const durationLabel = formatMicros(overlay.duration as never)

  return (
    <Animated.View
      style={[
        styles.bar,
        {
          left: props.leadingPad + bar.x,
          top: bar.lane * props.laneHeight,
          height: props.laneHeight - 2,
          backgroundColor: props.selected ? theme.clipSelected : theme.clip,
          borderColor: theme.clipBorder,
        },
        style,
      ]}
    >
      <Pressable
        style={StyleSheet.absoluteFill}
        accessibilityRole="button"
        /*
          Everything a person needs without seeing the bar: what it says, where
          it is in the run, when it starts and how long it lasts. An id would
          tell them nothing.
        */
        accessibilityLabel={`${props.label}, starts ${startLabel}, lasts ${durationLabel}`}
        accessibilityState={{ selected: props.selected }}
        accessibilityActions={ACTIONS.map((a) => ({ name: a, label: ACTION_LABELS[a] }))}
        onAccessibilityAction={(event) => {
          const action = event.nativeEvent.actionName as TextBarAction
          if (action === 'edit') props.onEdit(id)
          else props.onNudge?.(id, action)
        }}
        onPress={() => (props.selected ? props.onEdit(id) : props.onSelect(id))}
        testID={`text-bar-${id}`}
      >
        <Text
          numberOfLines={1}
          style={[styles.label, { color: props.selected ? theme.background : theme.text }]}
        >
          {props.label}
        </Text>
      </Pressable>
    </Animated.View>
  )
}

const styles = StyleSheet.create({
  track: { width: '100%', overflow: 'hidden' },
  bar: {
    position: 'absolute',
    borderRadius: 4,
    borderWidth: StyleSheet.hairlineWidth,
    justifyContent: 'center',
    overflow: 'hidden',
  },
  label: { ...TYPE.label, paddingHorizontal: 6 },
})
