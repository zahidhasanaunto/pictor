import {
  clampCropTransform,
  cropFitScale,
  cropPanBounds,
  focalZoomTransform,
  type ImageLayerData,
  type Transform,
} from '@pictor-sdk/core'
import { useCanvasMetrics } from '@pictor-sdk/skia'
import React, { useEffect, useMemo, useRef } from 'react'
import { StyleSheet } from 'react-native'
import { Gesture, GestureDetector } from 'react-native-gesture-handler'
import Animated, { useDerivedValue, useSharedValue, withTiming } from 'react-native-reanimated'
import { runOnJS } from 'react-native-worklets'
import { useTargetImageLayer } from '../panels/useTargetImageLayer'
import { useEditor } from '@pictor-sdk/core'
import { useInteractionState } from './interactionState'

/** Overrides for crop gestures, defaulting to the profile's interaction settings. */
export interface CropGestureSurfaceProps {
  /** Override profile crop fit for this surface. */
  fit?: 'contain' | 'cover'
  maxScale?: number
  /** Enable free two-finger rotation; disabled by the default Post profile. */
  rotationEnabled?: boolean
  /** Optional host haptic/motion callback. */
  onInteractionChange?: (active: boolean) => void
}

/**
 * Fixed-viewport photo crop gestures. Pan and focal-point pinch run as shared
 * values on the UI thread; one normalized transform is committed on release.
 */
export function CropGestureSurface({ fit, maxScale, rotationEnabled, onInteractionChange }: CropGestureSurfaceProps) {
  const { document, dispatch, profile } = useEditor()
  const layer = useTargetImageLayer()
  const metrics = useCanvasMetrics()
  const interaction = useInteractionState()
  const config = profile.interaction?.crop
  const source = (layer?.data as ImageLayerData | undefined)?.intrinsic
  const resolvedFit = fit ?? config?.fit ?? 'contain'
  const resolvedMax = maxScale ?? config?.maxScale ?? 8
  const resolvedRotation = rotationEnabled ?? config?.rotationEnabled ?? false

  const liveX = useSharedValue(layer?.transform.x ?? 0.5)
  const liveY = useSharedValue(layer?.transform.y ?? 0.5)
  const liveScale = useSharedValue(layer?.transform.scale ?? 1)
  // Seed from React state directly; reading shared values during render trips
  // Reanimated strict mode on real devices.
  const baseX = useSharedValue(layer?.transform.x ?? 0.5)
  const baseY = useSharedValue(layer?.transform.y ?? 0.5)
  const baseScale = useSharedValue(layer?.transform.scale ?? 1)
  const liveRotation = useSharedValue(layer?.transform.rotation ?? 0)
  const baseRotation = useSharedValue(layer?.transform.rotation ?? 0)
  const panX = useSharedValue(0)
  const panY = useSharedValue(0)
  const pinchScale = useSharedValue(1)
  const rotateDelta = useSharedValue(0)
  const focalX = useSharedValue(0.5)
  const focalY = useSharedValue(0.5)
  const activeRecognizers = useSharedValue(0)
  const commitTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const minScale = source
    ? cropFitScale(source, document.size, resolvedFit, layer?.transform.rotation ?? 0)
    : 1

  useEffect(() => {
    if (!layer) return
    liveX.value = layer.transform.x
    liveY.value = layer.transform.y
    liveScale.value = layer.transform.scale
    liveRotation.value = layer.transform.rotation
  // Shared-value identities are stable; only committed scalar values resync them.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layer?.transform.x, layer?.transform.y, layer?.transform.scale, layer?.transform.rotation])

  const previewTransform = useDerivedValue(() => {
    const ratio = liveScale.value / Math.max(baseScale.value, 0.000001)
    return [
      { translateX: liveX.value * document.size.width },
      { translateY: liveY.value * document.size.height },
      { rotate: liveRotation.value - baseRotation.value },
      { scale: ratio },
      { translateX: -baseX.value * document.size.width },
      { translateY: -baseY.value * document.size.height },
    ]
  }, [document.size.width, document.size.height])

  useEffect(() => {
    if (!layer) return
    interaction.setPreview({ layerId: layer.id, transform: previewTransform })
    return () => interaction.setPreview(null)
  // Register by layer identity; crop-active context changes must not replace it.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layer?.id, previewTransform, interaction.setPreview])

  const setActive = (active: boolean) => {
    interaction.setCropActive(active)
    onInteractionChange?.(active)
  }

  const commit = (candidate: Transform) => {
    if (!layer || !source) return
    if (commitTimer.current) clearTimeout(commitTimer.current)
    const settledMinScale = cropFitScale(source, document.size, resolvedFit, candidate.rotation)
    const bounds = cropPanBounds(source, document.size, candidate.scale, settledMinScale, resolvedMax, candidate.rotation)
    const settled = clampCropTransform(candidate, bounds)
    liveX.value = withTiming(settled.x, { duration: 160 })
    liveY.value = withTiming(settled.y, { duration: 160 })
    liveScale.value = withTiming(settled.scale, { duration: 160 })
    liveRotation.value = withTiming(settled.rotation, { duration: 160 })
    commitTimer.current = setTimeout(() => {
      dispatch({
        type: 'layer/transform',
        id: layer.id,
        patch: {
          x: settled.x,
          y: settled.y,
          scale: settled.scale,
          ...(resolvedRotation ? { rotation: settled.rotation } : {}),
        },
      })
      baseX.value = settled.x
      baseY.value = settled.y
      baseScale.value = settled.scale
      baseRotation.value = settled.rotation
      liveX.value = settled.x
      liveY.value = settled.y
      liveScale.value = settled.scale
      liveRotation.value = settled.rotation
      setActive(false)
    }, 165)
  }

  const toggleZoom = (xDp: number, yDp: number) => {
    if (!layer || !source || !metrics) return
    baseX.value = layer.transform.x
    baseY.value = layer.transform.y
    baseScale.value = layer.transform.scale
    baseRotation.value = layer.transform.rotation
    liveX.value = layer.transform.x
    liveY.value = layer.transform.y
    liveScale.value = layer.transform.scale
    liveRotation.value = layer.transform.rotation
    setActive(true)
    const atMinimum = Math.abs(layer.transform.scale - minScale) < 0.01
    const targetScale = atMinimum
      ? Math.min(resolvedMax, minScale * (config?.doubleTapScale ?? 2))
      : minScale
    commit(focalZoomTransform(layer.transform, targetScale, {
      x: xDp / metrics.width,
      y: yDp / metrics.height,
    }))
  }

  const gesture = useMemo(() => {
    if (!metrics || !source || !layer) return Gesture.Tap()
    const begin = () => {
      'worklet'
      if (activeRecognizers.value === 0) {
        baseX.value = liveX.value
        baseY.value = liveY.value
        baseScale.value = liveScale.value
        baseRotation.value = liveRotation.value
        panX.value = 0
        panY.value = 0
        pinchScale.value = 1
        rotateDelta.value = 0
        runOnJS(setActive)(true)
      }
      activeRecognizers.value += 1
    }
    const updateLive = () => {
      'worklet'
      const rotation = baseRotation.value + rotateDelta.value
      const naturalWidth = document.size.width
      const naturalHeight = document.size.width * (source.height / source.width)
      const cos = Math.abs(Math.cos(rotation))
      const sin = Math.abs(Math.sin(rotation))
      const rotatedWidth = naturalWidth * cos + naturalHeight * sin
      const rotatedHeight = naturalWidth * sin + naturalHeight * cos
      const widthScale = document.size.width / rotatedWidth
      const heightScale = document.size.height / rotatedHeight
      const dynamicMin = resolvedFit === 'contain' ? Math.min(widthScale, heightScale) : Math.max(widthScale, heightScale)
      const rawScale = baseScale.value * pinchScale.value
      const resistance = config?.resistance ?? 0.35
      const scale = rawScale < dynamicMin
        ? dynamicMin - (dynamicMin - rawScale) * resistance
        : rawScale > resolvedMax
          ? resolvedMax + (rawScale - resolvedMax) * resistance
          : rawScale
      const ratio = scale / Math.max(baseScale.value, 0.000001)
      const zoomX = focalX.value - (focalX.value - baseX.value) * ratio
      const zoomY = focalY.value - (focalY.value - baseY.value) * ratio
      liveRotation.value = rotation
      const dx = Math.max(0, (rotatedWidth * scale - document.size.width) / (2 * document.size.width))
      const dy = Math.max(0, (rotatedHeight * scale - document.size.height) / (2 * document.size.height))
      liveScale.value = scale
      const rawX = zoomX + panX.value
      const rawY = zoomY + panY.value
      const minX = 0.5 - dx
      const maxX = 0.5 + dx
      const minY = 0.5 - dy
      const maxY = 0.5 + dy
      liveX.value = rawX < minX ? minX - (minX - rawX) * resistance : rawX > maxX ? maxX + (rawX - maxX) * resistance : rawX
      liveY.value = rawY < minY ? minY - (minY - rawY) * resistance : rawY > maxY ? maxY + (rawY - maxY) * resistance : rawY
    }
    const finish = () => {
      'worklet'
      activeRecognizers.value = Math.max(0, activeRecognizers.value - 1)
      if (activeRecognizers.value === 0) {
        runOnJS(commit)({
          x: liveX.value,
          y: liveY.value,
          scale: liveScale.value,
          rotation: liveRotation.value,
          ...(layer.transform.anchor ? { anchor: layer.transform.anchor } : {}),
          ...(layer.transform.flipX !== undefined ? { flipX: layer.transform.flipX } : {}),
          ...(layer.transform.flipY !== undefined ? { flipY: layer.transform.flipY } : {}),
        })
      }
    }
    const pan = Gesture.Pan()
      .minPointers(1)
      .onStart(begin)
      .onUpdate((event) => {
        'worklet'
        panX.value = event.translationX / metrics.width
        panY.value = event.translationY / metrics.height
        updateLive()
      })
      .onFinalize(finish)
    const pinch = Gesture.Pinch()
      .onStart(begin)
      .onUpdate((event) => {
        'worklet'
        pinchScale.value = event.scale
        focalX.value = event.focalX / metrics.width
        focalY.value = event.focalY / metrics.height
        updateLive()
      })
      .onFinalize(finish)
    const rotate = Gesture.Rotation()
      .enabled(resolvedRotation)
      .onStart(begin)
      .onUpdate((event) => {
        'worklet'
        rotateDelta.value = event.rotation
        updateLive()
      })
      .onFinalize(finish)
    const doubleTap = Gesture.Tap()
      .numberOfTaps(2)
      .onEnd((event) => {
        'worklet'
        runOnJS(toggleZoom)(event.x, event.y)
      })
    return Gesture.Exclusive(doubleTap, Gesture.Simultaneous(pan, pinch, rotate))
  // Gesture worklets read stable shared values; recreate only for geometry/config changes.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [metrics, source, layer, resolvedFit, resolvedMax, resolvedRotation, minScale, document.size.width, document.size.height, config?.resistance, config?.doubleTapScale])

  if (!layer) return null
  return (
    <GestureDetector gesture={gesture}>
      <Animated.View style={StyleSheet.absoluteFill} />
    </GestureDetector>
  )
}
