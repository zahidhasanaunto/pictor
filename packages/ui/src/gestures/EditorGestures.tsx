import { useEditorStore } from '@pictor-sdk/core'
import { useCanvasMetrics } from '@pictor-sdk/skia'
import React, { useMemo, useRef } from 'react'
import { StyleSheet } from 'react-native'
import { Gesture, GestureDetector } from 'react-native-gesture-handler'
import Animated from 'react-native-reanimated'
import { runOnJS } from 'react-native-worklets'
import {
  createGestureController,
  type GestureSnapEvent,
} from './controller'

/** Overrides forwarded to whichever gesture surface the active tool mounts. */
export interface EditorGesturesProps {
  /** Optional haptic hook — fired once per snap engagement. */
  onSnap?: (event: GestureSnapEvent) => void
}

/**
 * Invisible gesture surface for <EditorCanvas children={…}/>: tap to select,
 * pan/pinch/rotate the selected layer. Recognizers run simultaneously on the
 * UI thread; commits are batched into a single undo step (see controller).
 */
export function EditorGestures({ onSnap }: EditorGesturesProps) {
  const store = useEditorStore()
  const metrics = useCanvasMetrics()
  const metricsRef = useRef(metrics)
  metricsRef.current = metrics
  const onSnapRef = useRef(onSnap)
  onSnapRef.current = onSnap

  const controller = useMemo(
    () =>
      createGestureController(store, () => metricsRef.current, {
        onSnap: (e) => onSnapRef.current?.(e),
      }),
    // metricsRef/onSnap are read through refs — store identity is the only dep
    [store],
  )

  const gesture = useMemo(() => {
    const tap = Gesture.Tap().onEnd((e) => {
      'worklet'
      runOnJS(controller.tap)(e.x, e.y)
    })
    const pan = Gesture.Pan()
      .minPointers(1)
      .onStart(() => {
        'worklet'
        runOnJS(controller.begin)()
      })
      .onUpdate((e) => {
        'worklet'
        runOnJS(controller.setPan)(e.translationX, e.translationY)
      })
      .onFinalize(() => {
        'worklet'
        runOnJS(controller.end)()
      })
    const pinch = Gesture.Pinch()
      .onStart(() => {
        'worklet'
        runOnJS(controller.begin)()
      })
      .onUpdate((e) => {
        'worklet'
        runOnJS(controller.setPinch)(e.scale)
      })
      .onFinalize(() => {
        'worklet'
        runOnJS(controller.end)()
      })
    const rotate = Gesture.Rotation()
      .onStart(() => {
        'worklet'
        runOnJS(controller.begin)()
      })
      .onUpdate((e) => {
        'worklet'
        runOnJS(controller.setRotate)(e.rotation)
      })
      .onFinalize(() => {
        'worklet'
        runOnJS(controller.end)()
      })
    return Gesture.Race(
      Gesture.Simultaneous(pan, pinch, rotate),
      tap,
    )
  }, [controller])

  return (
    <GestureDetector gesture={gesture}>
      <Animated.View style={StyleSheet.absoluteFill} />
    </GestureDetector>
  )
}
