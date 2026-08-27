import {
  doubleTapMediaTransform,
  isBaseImageLayer,
  isSameTransform,
  mediaConfigFromProfile,
  useEditor,
  type ImageLayerData,
  type Layer,
  type Transform,
} from '@pictor/core'
import { preferResolvedSize, useCanvasMetrics, useResolvedImageSize } from '@pictor/skia'
import React, { useCallback, useEffect, useMemo, useRef } from 'react'
import { StyleSheet } from 'react-native'
import { Gesture, GestureDetector } from 'react-native-gesture-handler'
import Animated, {
  cancelAnimation,
  useDerivedValue,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated'
import { runOnJS } from 'react-native-worklets'
import {
  composeMediaGestureUI,
  onRecognizerBegin,
  onRecognizerEnd,
} from './mediaGestureWorklet'
import { createSettleCoordinator, type SettleCoordinator } from './settleCoordinator'
import { useInteractionState } from './interactionState'

export interface StoryMediaGestureSurfaceProps {
  /** Fired when a media gesture starts and ends — for host haptics/chrome. */
  onInteractionChange?: (active: boolean) => void
}

/** Find the document's base media — the bottom-most layer, if it is an image. */
export function useBaseMediaLayer(): Layer | undefined {
  const { document } = useEditor()
  const base = document.layers[0]
  return base && isBaseImageLayer(document.layers, base.id) ? base : undefined
}

/**
 * Direct manipulation of the Story base photo: one-finger reposition, focal
 * pinch and rotation, held inside rotation-aware pan bounds with rubber-band
 * resistance and a bounded settle.
 *
 * Mounted only while the `media` tool is active, so it cannot compete with
 * overlay or drawing gestures. The transform is written to the document once
 * per settled gesture; because the tool session already opened a history batch
 * (see `ToolPanelHost`), a whole session of adjustments collapses into one undo
 * entry, and a session that changed nothing records none.
 */
export function StoryMediaGestureSurface({
  onInteractionChange,
}: StoryMediaGestureSurfaceProps) {
  const { document, dispatch, profile } = useEditor()
  const metrics = useCanvasMetrics()
  const { setPreview } = useInteractionState()
  const layer = useBaseMediaLayer()

  const config = useMemo(
    () => mediaConfigFromProfile(profile.interaction?.media),
    [profile],
  )
  // The renderer sizes the layer from the DECODED image, so geometry must use
  // the same number. A declared intrinsic of 0x0 is normal for a remote URL.
  const declared = (layer?.data as ImageLayerData | undefined)?.intrinsic
  const resolved = useResolvedImageSize((layer?.data as ImageLayerData | undefined)?.source)
  const intrinsic = useMemo(
    () => preferResolvedSize(resolved, declared),
    [resolved, declared],
  )
  const canvas = document.size

  // ── live transform (UI thread) ──
  const liveX = useSharedValue(0.5)
  const liveY = useSharedValue(0.5)
  const liveScale = useSharedValue(1)
  const liveRotation = useSharedValue(0)
  // committed transform: the preview is always a delta from this
  const committedX = useSharedValue(0.5)
  const committedY = useSharedValue(0.5)
  const committedScale = useSharedValue(1)
  const committedRotation = useSharedValue(0)
  // ── frame base, re-captured on every pointer-count change ──
  const baseX = useSharedValue(0.5)
  const baseY = useSharedValue(0.5)
  const baseScale = useSharedValue(1)
  const baseRotation = useSharedValue(0)
  // ── recognizer origins, subtracted so each frame starts from zero ──
  const originPanX = useSharedValue(0)
  const originPanY = useSharedValue(0)
  const originPinch = useSharedValue(1)
  const originRotate = useSharedValue(0)
  const rawPanX = useSharedValue(0)
  const rawPanY = useSharedValue(0)
  const rawPinch = useSharedValue(1)
  const rawRotate = useSharedValue(0)
  const focalX = useSharedValue(0.5)
  const focalY = useSharedValue(0.5)
  const pointers = useSharedValue(0)
  const active = useSharedValue(false)
  /** How many of pan/pinch/rotation are still live. */
  const recognizers = useSharedValue(0)
  /** True while the settle animation owns the live values. */
  const settling = useSharedValue(false)
  /** Monotonic settle token; only the newest settle may clear `settling`. */
  const settleToken = useSharedValue(0)

  const committed = layer?.transform

  // Re-seed from the document whenever the committed transform changes from
  // outside the gesture (undo, Cancel, a fresh photo).
  useEffect(() => {
    if (!committed) return
    // Never fight the settle animation: the commit that ends a gesture changes
    // `committed`, and re-seeding here would cancel the animation still running
    // toward exactly that value.
    if (settling.value || active.value) return
    liveX.value = committed.x
    liveY.value = committed.y
    liveScale.value = committed.scale
    liveRotation.value = committed.rotation
    committedX.value = committed.x
    committedY.value = committed.y
    committedScale.value = committed.scale
    committedRotation.value = committed.rotation
    // shared values are stable refs; only committed scalars resync them
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [committed?.x, committed?.y, committed?.scale, committed?.rotation])

  const previewTransform = useDerivedValue(() => {
    const ratio = liveScale.value / Math.max(committedScale.value, 1e-9)
    return [
      { translateX: liveX.value * canvas.width },
      { translateY: liveY.value * canvas.height },
      { rotate: liveRotation.value - committedRotation.value },
      { scale: ratio },
      { translateX: -committedX.value * canvas.width },
      { translateY: -committedY.value * canvas.height },
    ]
  }, [canvas.width, canvas.height])

  // Register the preview for the whole time the tool is open, so the canvas
  // renders the live transform without React state.
  useEffect(() => {
    if (!layer) return
    setPreview({ layerId: layer.id, transform: previewTransform })
    return () => setPreview(null)
  }, [layer?.id, previewTransform, setPreview, layer])

  const latest = useRef({ layer, dispatch, onInteractionChange })
  latest.current = { layer, dispatch, onInteractionChange }
  const settleCoordinatorRef = useRef<SettleCoordinator<Transform> | null>(null)

  const notify = useCallback((value: boolean) => {
    // A touch that lands during a settle takes ownership of the transform, so
    // the settle in flight must never commit its stale target. This runs in the
    // same `runOnJS` hop `begin()` already makes, and the interrupted
    // animation's own completion callback is queued ahead of it, so there is no
    // window in which the old settle can still write.
    if (value) settleCoordinatorRef.current?.cancel()
    latest.current.onInteractionChange?.(value)
  }, [])

  /**
   * Write the settled transform. One document write per gesture — and none at
   * all when the gesture settled exactly where it started, so a tap or a
   * there-and-back drag leaves the session clean.
   */
  const commitNow = useCallback((next: Transform) => {
    const current = latest.current.layer
    latest.current.onInteractionChange?.(false)
    if (!current) return
    if (isSameTransform(current.transform, next)) return
    latest.current.dispatch({
      type: 'layer/transform',
      id: current.id,
      patch: { x: next.x, y: next.y, scale: next.scale, rotation: next.rotation },
    })
  }, [])

  const settleCoordinator = useMemo(
    () => createSettleCoordinator<Transform>((target) => commitNow(target)),
    // commitNow reads through `latest`, so it is stable
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  )
  // `notify` is created before the coordinator exists, so it reaches it here.
  settleCoordinatorRef.current = settleCoordinator

  /**
   * Animate to `target`, then write it. The write happens in the animation's
   * completion callback — writing first would change `committed` and cancel the
   * very animation heading there.
   */
  const settleTo = useCallback(
    (target: Transform, duration: number) => {
      settling.value = true
      settleToken.value += 1
      // Starting a settle while another is running makes the old animation
      // report `finished: false`, and that late callback must not clear the
      // flag the new settle just raised.
      const mine = settleToken.value
      settleCoordinator.settle(target, (done) => {
        liveX.value = withTiming(target.x, { duration })
        liveY.value = withTiming(target.y, { duration })
        liveRotation.value = withTiming(target.rotation, { duration })
        // one controlling animation reports for all four
        liveScale.value = withTiming(target.scale, { duration }, (finished) => {
          'worklet'
          if (settleToken.value === mine) settling.value = false
          runOnJS(done)(finished === true)
        })
      })
    },
    // shared values are stable refs, so they are deliberately not dependencies
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [settleCoordinator],
  )

  // Abandon a settle in flight if the tool closes or the surface unmounts, so
  // no stale transform is written after the session has gone.
  useEffect(
    () => () => {
      settleCoordinator.cancel()
      cancelAnimation(liveX)
      cancelAnimation(liveY)
      cancelAnimation(liveScale)
      cancelAnimation(liveRotation)
      settling.value = false
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [settleCoordinator],
  )

  const runDoubleTap = useCallback(
    (xDp: number, yDp: number) => {
      const current = latest.current.layer
      if (!current || !metrics) return
      const target = doubleTapMediaTransform(current.transform, canvas, intrinsic, config, {
        x: xDp / metrics.width,
        y: yDp / metrics.height,
      })
      settleTo(target, config.settleMs)
    },
    [metrics, canvas, intrinsic, config, settleTo],
  )

  const gesture = useMemo(() => {
    const width = metrics?.width ?? 0
    const height = metrics?.height ?? 0
    const settleMs = config.settleMs

    const rebase = () => {
      'worklet'
      baseX.value = liveX.value
      baseY.value = liveY.value
      baseScale.value = liveScale.value
      baseRotation.value = liveRotation.value
      originPanX.value = rawPanX.value
      originPanY.value = rawPanY.value
      originPinch.value = rawPinch.value
      originRotate.value = rawRotate.value
    }

    const recompute = () => {
      'worklet'
      if (!active.value || width === 0 || height === 0) return
      const out = composeMediaGestureUI(
        {
          x: baseX.value,
          y: baseY.value,
          scale: baseScale.value,
          rotation: baseRotation.value,
        },
        {
          panX: (rawPanX.value - originPanX.value) / width,
          panY: (rawPanY.value - originPanY.value) / height,
          pinch: rawPinch.value / Math.max(originPinch.value, 1e-9),
          rotate: rawRotate.value - originRotate.value,
          focalX: focalX.value,
          focalY: focalY.value,
        },
        canvas,
        intrinsic,
        config,
        false,
      )
      liveX.value = out.x
      liveY.value = out.y
      liveScale.value = out.scale
      liveRotation.value = out.rotation
    }

    /** Re-base whenever the pointer count changes, so lifting a finger cannot jump. */
    const syncPointers = (count: number) => {
      'worklet'
      if (active.value && count !== pointers.value) {
        pointers.value = count
        rebase()
      }
    }

    const begin = (count: number) => {
      'worklet'
      const started = onRecognizerBegin(recognizers.value)
      recognizers.value = started.count
      if (!started.isFirst) {
        // a second or third recognizer joining an interaction already in flight
        syncPointers(count)
        return
      }
      // Take the transform away from any settle in flight. The animations are
      // stopped first so `live*` holds what is actually on screen, and that is
      // what the new gesture bases itself on — grabbing a photo mid-settle
      // continues from where the finger sees it, with no jump.
      settleToken.value += 1
      settling.value = false
      cancelAnimation(liveX)
      cancelAnimation(liveY)
      cancelAnimation(liveScale)
      cancelAnimation(liveRotation)
      active.value = true
      pointers.value = count
      rawPanX.value = 0
      rawPanY.value = 0
      rawPinch.value = 1
      rawRotate.value = 0
      originPanX.value = 0
      originPanY.value = 0
      originPinch.value = 1
      originRotate.value = 0
      baseX.value = liveX.value
      baseY.value = liveY.value
      baseScale.value = liveScale.value
      baseRotation.value = liveRotation.value
      focalX.value = liveX.value
      focalY.value = liveY.value
      runOnJS(notify)(true)
    }

    const finish = () => {
      'worklet'
      const ended = onRecognizerEnd(recognizers.value)
      recognizers.value = ended.count
      // Pinch and rotation finalise as soon as a finger lifts while the pan
      // recognizer keeps running with the remaining one. Ending here would cut
      // the interaction short, so wait for the last recognizer.
      if (!ended.isLast || !active.value) return
      active.value = false
      pointers.value = 0
      // settle: hard-clamp back inside the bounds, then animate there
      const settled = composeMediaGestureUI(
        {
          x: baseX.value,
          y: baseY.value,
          scale: baseScale.value,
          rotation: baseRotation.value,
        },
        {
          panX: (rawPanX.value - originPanX.value) / width,
          panY: (rawPanY.value - originPanY.value) / height,
          pinch: rawPinch.value / Math.max(originPinch.value, 1e-9),
          rotate: rawRotate.value - originRotate.value,
          focalX: focalX.value,
          focalY: focalY.value,
        },
        canvas,
        intrinsic,
        config,
        true,
      )
      runOnJS(settleTo)(settled, settleMs)
    }

    const pan = Gesture.Pan()
      .minPointers(1)
      .maxPointers(2)
      .onBegin((e) => {
        'worklet'
        begin(e.numberOfPointers)
      })
      // A recognizer only activates once the finger has travelled past the
      // touch slop, and by then its cumulative value already includes that
      // travel. Taking the origin at activation is what keeps the photo still
      // under the finger; taking it at touch-down makes it leap by the slop.
      .onStart((e) => {
        'worklet'
        rawPanX.value = e.translationX
        rawPanY.value = e.translationY
        originPanX.value = e.translationX
        originPanY.value = e.translationY
      })
      .onUpdate((e) => {
        'worklet'
        rawPanX.value = e.translationX
        rawPanY.value = e.translationY
        syncPointers(e.numberOfPointers)
        recompute()
      })
      .onFinalize(() => {
        'worklet'
        finish()
      })

    const pinch = Gesture.Pinch()
      .onBegin((e) => {
        'worklet'
        begin(e.numberOfPointers)
      })
      .onStart((e) => {
        'worklet'
        rawPinch.value = e.scale
        originPinch.value = e.scale
        focalX.value = e.focalX / width
        focalY.value = e.focalY / height
      })
      .onUpdate((e) => {
        'worklet'
        rawPinch.value = e.scale
        focalX.value = e.focalX / width
        focalY.value = e.focalY / height
        syncPointers(e.numberOfPointers)
        recompute()
      })
      .onFinalize(() => {
        'worklet'
        finish()
      })

    const rotate = Gesture.Rotation()
      .enabled(config.rotationEnabled)
      .onBegin((e) => {
        'worklet'
        begin(e.numberOfPointers)
      })
      .onStart((e) => {
        'worklet'
        rawRotate.value = e.rotation
        originRotate.value = e.rotation
        focalX.value = e.anchorX / width
        focalY.value = e.anchorY / height
      })
      .onUpdate((e) => {
        'worklet'
        rawRotate.value = e.rotation
        focalX.value = e.anchorX / width
        focalY.value = e.anchorY / height
        syncPointers(e.numberOfPointers)
        recompute()
      })
      .onFinalize(() => {
        'worklet'
        finish()
      })

    const doubleTap = Gesture.Tap()
      .numberOfTaps(2)
      .onEnd((e) => {
        'worklet'
        runOnJS(runDoubleTap)(e.x, e.y)
      })

    return Gesture.Exclusive(doubleTap, Gesture.Simultaneous(pan, pinch, rotate))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [metrics, canvas, intrinsic, config, settleTo, notify, runDoubleTap])

  if (!layer) return null
  return (
    <GestureDetector gesture={gesture}>
      <Animated.View style={StyleSheet.absoluteFill} />
    </GestureDetector>
  )
}
