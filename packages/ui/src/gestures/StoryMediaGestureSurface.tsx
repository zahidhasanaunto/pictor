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
import { useCanvasMetrics } from '@pictor/skia'
import React, { useCallback, useEffect, useMemo, useRef } from 'react'
import { StyleSheet } from 'react-native'
import { Gesture, GestureDetector } from 'react-native-gesture-handler'
import Animated, { useDerivedValue, useSharedValue, withTiming } from 'react-native-reanimated'
import { runOnJS } from 'react-native-worklets'
import { composeMediaGestureUI } from './mediaGestureWorklet'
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
  const intrinsic = useMemo(() => {
    const data = layer?.data as ImageLayerData | undefined
    const size = data?.intrinsic
    return size && size.width > 0 && size.height > 0 ? size : { width: 1, height: 1 }
  }, [layer])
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

  const committed = layer?.transform

  // Re-seed from the document whenever the committed transform changes from
  // outside the gesture (undo, Cancel, a fresh photo).
  useEffect(() => {
    if (!committed) return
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

  const notify = useCallback((value: boolean) => {
    latest.current.onInteractionChange?.(value)
  }, [])

  /**
   * Write the settled transform. One document write per gesture — and none at
   * all when the gesture settled exactly where it started, so a tap or a
   * there-and-back drag leaves the session clean.
   */
  const commit = useCallback((next: Transform) => {
    const current = latest.current.layer
    if (!current) return
    if (isSameTransform(current.transform, next)) {
      latest.current.onInteractionChange?.(false)
      return
    }
    latest.current.dispatch({
      type: 'layer/transform',
      id: current.id,
      patch: { x: next.x, y: next.y, scale: next.scale, rotation: next.rotation },
    })
    latest.current.onInteractionChange?.(false)
  }, [])

  const runDoubleTap = useCallback(
    (xDp: number, yDp: number) => {
      const current = latest.current.layer
      if (!current || !metrics) return
      const target = doubleTapMediaTransform(current.transform, canvas, intrinsic, config, {
        x: xDp / metrics.width,
        y: yDp / metrics.height,
      })
      liveX.value = withTiming(target.x, { duration: config.settleMs })
      liveY.value = withTiming(target.y, { duration: config.settleMs })
      liveScale.value = withTiming(target.scale, { duration: config.settleMs })
      liveRotation.value = withTiming(target.rotation, { duration: config.settleMs })
      commit(target)
    },
    // shared values are stable refs, so they are deliberately not dependencies
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [metrics, canvas, intrinsic, config, commit],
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
      if (active.value) {
        syncPointers(count)
        return
      }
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
      if (!active.value) return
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
      liveX.value = withTiming(settled.x, { duration: settleMs })
      liveY.value = withTiming(settled.y, { duration: settleMs })
      liveScale.value = withTiming(settled.scale, { duration: settleMs })
      liveRotation.value = withTiming(settled.rotation, { duration: settleMs })
      runOnJS(commit)(settled)
    }

    const pan = Gesture.Pan()
      .minPointers(1)
      .maxPointers(2)
      .onBegin((e) => {
        'worklet'
        begin(e.numberOfPointers)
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
  }, [metrics, canvas, intrinsic, config, commit, notify, runDoubleTap])

  if (!layer) return null
  return (
    <GestureDetector gesture={gesture}>
      <Animated.View style={StyleSheet.absoluteFill} />
    </GestureDetector>
  )
}
