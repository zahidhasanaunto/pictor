import { hitTestDocument, snapCenter, snapRotation, useEditor, useEditorStore, type Transform } from '@pictor/core'
import { useCanvasMetrics } from '@pictor/skia'
import React, { useEffect, useMemo, useRef } from 'react'
import { StyleSheet } from 'react-native'
import { Gesture, GestureDetector } from 'react-native-gesture-handler'
import Animated, { useDerivedValue, useSharedValue } from 'react-native-reanimated'
import { runOnJS } from 'react-native-worklets'
import { useInteractionState } from './interactionState'
import { type GestureSnapEvent } from './controller'

export interface LayerGestureSurfaceProps {
  onSnap?: (event: GestureSnapEvent) => void
}

/** UI-thread pan, focal pinch and rotation for the selected non-crop layer. */
export function LayerGestureSurface({ onSnap }: LayerGestureSurfaceProps) {
  const { document, selection, dispatch, profile } = useEditor()
  const store = useEditorStore()
  const metrics = useCanvasMetrics()
  const interaction = useInteractionState()
  const layer = document.layers.find((item) => item.id === selection[0])
  const config = profile.interaction?.layers
  const minScale = config?.minScale ?? 0.05
  const maxScale = config?.maxScale ?? 12
  const rotationEnabled = config?.rotationEnabled ?? true

  const liveX = useSharedValue(layer?.transform.x ?? 0.5)
  const liveY = useSharedValue(layer?.transform.y ?? 0.5)
  const liveScale = useSharedValue(layer?.transform.scale ?? 1)
  const liveRotation = useSharedValue(layer?.transform.rotation ?? 0)
  // Seed from React state directly; reading shared values during render trips
  // Reanimated strict mode on real devices.
  const baseX = useSharedValue(layer?.transform.x ?? 0.5)
  const baseY = useSharedValue(layer?.transform.y ?? 0.5)
  const baseScale = useSharedValue(layer?.transform.scale ?? 1)
  const baseRotation = useSharedValue(layer?.transform.rotation ?? 0)
  const panX = useSharedValue(0)
  const panY = useSharedValue(0)
  const pinchScale = useSharedValue(1)
  const rotateDelta = useSharedValue(0)
  const focalX = useSharedValue(0.5)
  const focalY = useSharedValue(0.5)
  const active = useSharedValue(0)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    if (!layer) return
    liveX.value = layer.transform.x
    liveY.value = layer.transform.y
    liveScale.value = layer.transform.scale
    liveRotation.value = layer.transform.rotation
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
    if (!layer || layer.locked) {
      interaction.setPreview(null)
      return
    }
    interaction.setPreview({ layerId: layer.id, transform: previewTransform })
    return () => interaction.setPreview(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layer?.id, layer?.locked, previewTransform, interaction.setPreview])

  const selectAt = (x: number, y: number) => {
    if (!metrics) return
    const hit = hitTestDocument(document, { x: x / metrics.width, y: y / metrics.height }, store.registry)
    store.select(hit ? [hit.id] : [])
  }

  const commit = (transform: Transform) => {
    if (!layer || layer.locked) return
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => {
      const sx = config?.centerSnap === false ? { value: transform.x, snapped: false } : snapCenter(transform.x)
      const sy = config?.centerSnap === false ? { value: transform.y, snapped: false } : snapCenter(transform.y)
      const sr = config?.rotationSnap === false ? { value: transform.rotation, snapped: false } : snapRotation(transform.rotation)
      if (sx.snapped) onSnap?.({ kind: 'centerX' })
      if (sy.snapped) onSnap?.({ kind: 'centerY' })
      if (sr.snapped) onSnap?.({ kind: 'rotation' })
      dispatch({ type: 'layer/transform', id: layer.id, patch: { x: sx.value, y: sy.value, scale: transform.scale, rotation: sr.value } })
      baseX.value = sx.value
      baseY.value = sy.value
      baseScale.value = transform.scale
      baseRotation.value = sr.value
      liveX.value = sx.value
      liveY.value = sy.value
      liveScale.value = transform.scale
      liveRotation.value = sr.value
    }, 24)
  }

  const gesture = useMemo(() => {
    const tap = Gesture.Tap().onEnd((event) => {
      'worklet'
      runOnJS(selectAt)(event.x, event.y)
    })
    if (!metrics || !layer || layer.locked) return tap
    const begin = () => {
      'worklet'
      if (active.value === 0) {
        baseX.value = liveX.value
        baseY.value = liveY.value
        baseScale.value = liveScale.value
        baseRotation.value = liveRotation.value
        panX.value = 0
        panY.value = 0
        pinchScale.value = 1
        rotateDelta.value = 0
      }
      active.value += 1
    }
    const update = () => {
      'worklet'
      const scale = Math.min(maxScale, Math.max(minScale, baseScale.value * pinchScale.value))
      const ratio = scale / Math.max(baseScale.value, 0.000001)
      liveScale.value = scale
      liveX.value = focalX.value - (focalX.value - baseX.value) * ratio + panX.value
      liveY.value = focalY.value - (focalY.value - baseY.value) * ratio + panY.value
      liveRotation.value = baseRotation.value + rotateDelta.value
    }
    const finish = () => {
      'worklet'
      active.value = Math.max(0, active.value - 1)
      if (active.value === 0) runOnJS(commit)({ x: liveX.value, y: liveY.value, scale: liveScale.value, rotation: liveRotation.value })
    }
    const pan = Gesture.Pan().minPointers(1).onStart(begin).onUpdate((event) => {
      'worklet'
      panX.value = event.translationX / metrics.width
      panY.value = event.translationY / metrics.height
      update()
    }).onFinalize(finish)
    const pinch = Gesture.Pinch().onStart(begin).onUpdate((event) => {
      'worklet'
      pinchScale.value = event.scale
      focalX.value = event.focalX / metrics.width
      focalY.value = event.focalY / metrics.height
      update()
    }).onFinalize(finish)
    const rotate = Gesture.Rotation().enabled(rotationEnabled).onStart(begin).onUpdate((event) => {
      'worklet'
      rotateDelta.value = event.rotation
      update()
    }).onFinalize(finish)
    return Gesture.Race(Gesture.Simultaneous(pan, pinch, rotate), tap)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [metrics, layer, minScale, maxScale, rotationEnabled, document.size.width, document.size.height])

  return <GestureDetector gesture={gesture}><Animated.View style={StyleSheet.absoluteFill} /></GestureDetector>
}
