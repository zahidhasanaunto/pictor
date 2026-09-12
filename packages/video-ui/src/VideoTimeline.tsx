import {
  clampZoom,
  layout,
  projectDuration,
  useVideoEditor,
  useVideoPlayhead,
  useVideoProject,
  useVideoSelection,
  usToPx,
  zoomAbout,
  type ThumbnailProvider,
  type TimelineViewport,
  type VideoClip,
} from '@pictor-sdk/video-core'
import React, { useCallback, useMemo, useRef, useState, type ReactNode } from 'react'
import { StyleSheet, View, type LayoutChangeEvent, type StyleProp, type ViewStyle } from 'react-native'
import { Gesture, GestureDetector } from 'react-native-gesture-handler'
import { runOnJS, useSharedValue, useAnimatedStyle } from 'react-native-reanimated'
import Animated from 'react-native-reanimated'
import { resolveTheme, VideoTrack, type TimelineTheme } from './components'
import {
  applyAutoscroll,
  clipAtX,
  dragAutoscroll,
  reorderTargetIndex,
  snapEdges,
  timeAtX,
  trimAtX,
  type TrimDrag,
} from './interactions'

/**
 * The timeline: a scrollable, zoomable track with the editing gestures on it.
 *
 * **What is on the UI thread and what is in React.** A scrub moves the playhead
 * sixty times a second and a pinch changes the scale as fast as fingers move;
 * neither can go through React state without dropping frames. So the gestures
 * write shared values, the playhead is an animated view reading one, and React
 * hears only *semantic* changes — the scrub ended here, the selection is now
 * this clip. During playback React re-renders when the user does something, not
 * when a frame is displayed.
 *
 * **Transactions.** A trim drag is one `transact`, opened when the gesture
 * begins and closed when it ends, so undo steps over the whole gesture. It is
 * closed on cancellation too — an interrupted drag or an unmount mid-gesture
 * must not leave a batch open, because the next edit would silently join it.
 *
 * Everything visual is replaceable through render props; everything structural
 * goes through the public store.
 *
 * @experimental
 */

/** @experimental */
export interface VideoTimelineProps {
  /** Injected by the host. Without one the strip is blank rather than broken. */
  provider?: ThumbnailProvider
  /** Starting scale. Pinch changes it from there. */
  pxPerSecond?: number
  heightPx?: number
  theme?: TimelineTheme
  style?: StyleProp<ViewStyle>
  /** Snap radius for scrubs and trims. Zero turns snapping off. */
  snapThresholdUs?: number
  /** Replace how each clip is drawn. */
  renderClip?: React.ComponentProps<typeof VideoTrack>['renderClip']
  /** Replace the playhead. */
  renderPlayhead?: (state: { x: number }) => ReactNode
  /** Anything drawn above the track — a ruler, labels, a host's own overlay. */
  children?: ReactNode
  /** Called when the user seeks, so a host can drive its player. */
  onSeek?: (timeUs: number) => void
}

/** @experimental */
export function VideoTimeline(props: VideoTimelineProps) {
  const theme = resolveTheme(props.theme)
  const height = props.heightPx ?? 56
  const project = useVideoProject()
  const [playheadUs, seek] = useVideoPlayhead()
  const [selection, select] = useVideoSelection()
  const editor = useVideoEditor()

  const placements = useMemo(() => layout(project), [project])
  const durationUs = useMemo(() => projectDuration(project), [project])
  const edges = useMemo(() => snapEdges(placements), [placements])

  const [widthPx, setWidthPx] = useState(0)
  const [pxPerSecond, setPxPerSecond] = useState(props.pxPerSecond ?? 60)
  const [scrollPx, setScrollPx] = useState(0)

  const view: TimelineViewport = useMemo(
    () => ({ pxPerSecond, widthPx, scrollPx }),
    [pxPerSecond, widthPx, scrollPx],
  )
  const viewRef = useRef(view)
  viewRef.current = view

  /**
   * The scrub position, on the UI thread.
   *
   * React never sees this move. The playhead view reads it directly, so a scrub
   * is a transform on the UI thread rather than a re-render per finger sample.
   */
  const scrubX = useSharedValue(0)
  const scrubbing = useSharedValue(false)

  /** What the pan currently means. Assigned below, referenced by autoscroll. */
  const panHandlerRef = useRef<(x: number) => void>(() => {})

  /**
   * Autoscroll while a drag sits near an edge, and follow the playhead.
   *
   * Without this, anything past the right edge is unreachable: the pan gesture
   * is spent on scrubbing and trimming, so there is no drag left over to scroll
   * with. The timer runs only while a gesture is near an edge, and stops the
   * moment it is not — a permanently running frame loop would keep React busy
   * for a timeline nobody is touching.
   */
  const autoscroll = useRef<ReturnType<typeof setInterval> | null>(null)
  const pointerX = useRef(0)

  const stopAutoscroll = useCallback(() => {
    if (autoscroll.current === null) return
    clearInterval(autoscroll.current)
    autoscroll.current = null
  }, [])

  const startAutoscroll = useCallback(() => {
    if (autoscroll.current !== null) return
    autoscroll.current = setInterval(() => {
      const current = viewRef.current
      const velocity = dragAutoscroll(current, pointerX.current)
      if (velocity === 0) return
      const contentWidthPx = usToPx(durationRef.current, current)
      const next = applyAutoscroll(current, velocity, AUTOSCROLL_TICK_MS / 1000, contentWidthPx)
      if (next === current.scrollPx) return
      setScrollPx(next)
      // The drag is still under the finger; what it points at has moved.
      panHandlerRef.current(pointerX.current)
    }, AUTOSCROLL_TICK_MS)
  }, [])

  const durationRef = useRef(durationUs)
  durationRef.current = durationUs

  React.useEffect(() => stopAutoscroll, [stopAutoscroll])

  /** The trim gesture in flight, and whether a batch is open for it. */
  const trim = useRef<TrimDrag | null>(null)
  const batchOpen = useRef(false)

  const openBatch = useCallback(() => {
    if (batchOpen.current) return
    batchOpen.current = true
    editor.dispatch({ type: 'history/beginBatch' })
  }, [editor])

  const closeBatch = useCallback(
    (cancelled: boolean) => {
      if (!batchOpen.current) return
      batchOpen.current = false
      editor.dispatch({ type: cancelled ? 'history/cancelBatch' : 'history/endBatch' })
    },
    [editor],
  )

  // An unmount mid-gesture must not leave a batch open: the next edit would
  // silently join it, and the user's undo would then walk back two things.
  React.useEffect(() => () => closeBatch(true), [closeBatch])

  const seekTo = useCallback(
    (timeUs: number) => {
      seek(timeUs)
      props.onSeek?.(timeUs)
    },
    [seek, props],
  )

  const onTap = useCallback(
    (x: number) => {
      const current = viewRef.current
      const hit = clipAtX(placements, current, x)
      select(hit ? [hit.clip.id] : [])
      seekTo(timeAtX(current, x, { edges, snapThresholdUs: props.snapThresholdUs, durationUs }))
    },
    [placements, select, seekTo, edges, props.snapThresholdUs, durationUs],
  )

  const onScrub = useCallback(
    (x: number) => {
      const current = viewRef.current
      seekTo(timeAtX(current, x, { edges, snapThresholdUs: props.snapThresholdUs, durationUs }))
    },
    [seekTo, edges, props.snapThresholdUs, durationUs],
  )

  const beginTrim = useCallback(
    (x: number) => {
      const current = viewRef.current
      const hit = clipAtX(placements, current, x)
      if (!hit || !selection.includes(hit.clip.id)) return false
      const rect = { start: hit.start }
      const edge = decideEdge(hit.clip, current, x, hit.start)
      if (!edge) return false
      trim.current = {
        clipId: hit.clip.id,
        edge,
        origin: hit.clip,
        originStartUs: rect.start,
      }
      openBatch()
      return true
    },
    [placements, selection, openBatch],
  )

  const updateTrim = useCallback(
    (x: number) => {
      const drag = trim.current
      if (!drag) return
      const bounds = trimAtX(drag, viewRef.current, x, {
        edges,
        snapThresholdUs: props.snapThresholdUs,
      })
      editor.trim(drag.clipId, bounds)
    },
    [editor, edges, props.snapThresholdUs],
  )

  const endTrim = useCallback(
    (cancelled: boolean) => {
      if (!trim.current) return
      trim.current = null
      closeBatch(cancelled)
    },
    [closeBatch],
  )

  const moveClip = useCallback(
    (clipId: string, x: number) => {
      const to = reorderTargetIndex(placements, viewRef.current, clipId, x)
      editor.transact(() => editor.reorder(clipId, to))
    },
    [placements, editor],
  )

  // ── Gestures ────────────────────────────────────────────────
  // Each is declared separately and composed, rather than one handler that
  // switches on state: a `Race` between them is what lets a long press mean
  // reorder while a plain pan means scrub, without either guessing.

  const tap = useMemo(
    () => Gesture.Tap().onEnd((event) => runOnJS(onTap)(event.x)),
    [onTap],
  )

  const pan = useMemo(
    () =>
      Gesture.Pan()
        .onBegin((event) => {
          scrubbing.value = true
          scrubX.value = event.x
          runOnJS(beginTrim)(event.x)
        })
        .onUpdate((event) => {
          scrubX.value = event.x
          runOnJS(dispatchPan)(event.x)
          runOnJS(trackPointer)(event.x)
        })
        .onEnd(() => {
          scrubbing.value = false
          runOnJS(endTrim)(false)
        })
        .onFinalize((_event, success) => {
          scrubbing.value = false
          runOnJS(stopAutoscroll)()
          if (!success) runOnJS(endTrim)(true)
        }),
    // `dispatchPan` is stable through the ref below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [beginTrim, endTrim],
  )

  /**
   * The pan means one of three things, decided when it begins.
   *
   * A ref rather than a dependency of the gesture, because a gesture rebuilt
   * mid-drag loses its state — and the three modes need the same continuous
   * pan, not three competing ones.
   */
  const reordering = useRef<string | null>(null)
  const panHandler = panHandlerRef
  panHandler.current = (x: number) => {
    if (trim.current) updateTrim(x)
    else if (reordering.current) return // the drop index is decided on release
    else onScrub(x)
  }
  function dispatchPan(x: number) {
    panHandler.current(x)
  }

  function trackPointer(x: number) {
    pointerX.current = x
    if (dragAutoscroll(viewRef.current, x) === 0) stopAutoscroll()
    else startAutoscroll()
  }

  /**
   * A long press picks a clip up; the pan that follows carries it.
   *
   * Reorder is committed on release rather than continuously: `clip/reorder`
   * per finger sample would push an entry per pixel and make the timeline
   * reflow under the finger it is following.
   */
  const longPress = useMemo(
    () =>
      Gesture.LongPress()
        .minDuration(350)
        .onStart((event) => runOnJS(beginReorder)(event.x))
        .onEnd((event, success) => runOnJS(endReorder)(event.x, success)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  )

  function beginReorder(x: number) {
    const hit = clipAtX(placements, viewRef.current, x)
    reordering.current = hit?.clip.id ?? null
    if (hit) select([hit.clip.id])
  }

  function endReorder(x: number, success: boolean) {
    const clipId = reordering.current
    reordering.current = null
    if (!clipId || !success) return
    moveClip(clipId, x)
  }

  const pinchBase = useRef(pxPerSecond)
  const pinch = useMemo(
    () =>
      Gesture.Pinch()
        .onBegin(() => runOnJS(rememberScale)())
        .onUpdate((event) => runOnJS(applyPinch)(event.scale, event.focalX)),
    [],
  )

  function rememberScale() {
    pinchBase.current = viewRef.current.pxPerSecond
  }

  function applyPinch(scale: number, focalX: number) {
    const base = { ...viewRef.current, pxPerSecond: pinchBase.current }
    const next = zoomAbout(base, scale, focalX)
    setPxPerSecond(clampZoom(next.pxPerSecond))
    setScrollPx(next.scrollPx)
  }

  const gesture = useMemo(
    () => Gesture.Simultaneous(pinch, Gesture.Race(longPress, pan, tap)),
    [pinch, longPress, pan, tap],
  )

  const playheadStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: scrubbing.value ? scrubX.value : 0 }],
    opacity: scrubbing.value ? 1 : 0,
  }))

  /**
   * Keep the playhead in view.
   *
   * Only when it has actually left the viewport, and only far enough to bring
   * it back to a third of the way in: recentring on every position update would
   * make the timeline slide continuously under a stationary finger.
   */
  React.useEffect(() => {
    if (widthPx <= 0) return
    const x = usToPx(playheadUs, view) - scrollPx
    if (x >= 0 && x <= widthPx) return
    const target = Math.max(0, usToPx(playheadUs, view) - widthPx / 3)
    setScrollPx(target)
  }, [playheadUs, widthPx, view, scrollPx])

  const restingX = usToPx(playheadUs, view) - scrollPx

  const onLayout = useCallback((event: LayoutChangeEvent) => {
    setWidthPx(event.nativeEvent.layout.width)
  }, [])

  return (
    <GestureDetector gesture={gesture}>
      <View
        onLayout={onLayout}
        style={[styles.root, { height, backgroundColor: theme.background }, props.style]}
      >
        <VideoTrack
          placements={placements}
          view={view}
          selection={selection}
          heightPx={height}
          provider={props.provider}
          theme={props.theme}
          renderClip={props.renderClip}
        />
        {props.renderPlayhead ? (
          props.renderPlayhead({ x: restingX })
        ) : (
          <>
            <View
              pointerEvents="none"
              style={[styles.playhead, { left: restingX, height, backgroundColor: theme.playhead }]}
            />
            {/* The scrub playhead: driven on the UI thread, so dragging it does
                not re-render React on every finger sample. */}
            <Animated.View
              pointerEvents="none"
              style={[styles.playhead, { height, backgroundColor: theme.playhead }, playheadStyle]}
            />
          </>
        )}
        {props.children}
      </View>
    </GestureDetector>
  )
}

/**
 * Which handle a touch is on, or null for the clip's body.
 *
 * Measured against the clip's own ends rather than a hit-test on the handle
 * views: the handles are decorative and `pointerEvents="none"`, because a
 * child view that swallowed the touch would break the single pan gesture that
 * has to serve both scrubbing and trimming.
 */
function decideEdge(
  clip: VideoClip,
  view: TimelineViewport,
  x: number,
  startUs: number,
): 'left' | 'right' | null {
  const grabPx = 22
  const left = usToPx(startUs, view) - view.scrollPx
  const width = usToPx((clip.sourceOut - clip.sourceIn) / (clip.speed > 0 ? clip.speed : 1), view)
  if (x - left <= grabPx) return 'left'
  if (left + width - x <= grabPx) return 'right'
  return null
}

/** How often autoscroll advances while a drag sits near an edge. */
const AUTOSCROLL_TICK_MS = 32

const styles = StyleSheet.create({
  root: { overflow: 'hidden', position: 'relative' },
  playhead: { position: 'absolute', top: 0, width: 2 },
})
