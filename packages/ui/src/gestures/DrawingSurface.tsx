import { useEditor, useEditorStore } from '@pictor-sdk/core'
import { samplePixelColor, useCanvasMetrics, useRenderer } from '@pictor-sdk/skia'
import React, { useMemo, useRef } from 'react'
import { StyleSheet } from 'react-native'
import { Gesture, GestureDetector } from 'react-native-gesture-handler'
import Animated from 'react-native-reanimated'
import { runOnJS } from 'react-native-worklets'
import { useUiState } from '../uiState'
import { createDrawController, type BrushConfig } from './drawController'

/** The brush a drawing session starts with. */
export const DEFAULT_BRUSH: BrushConfig = { brush: 'pen', color: '#ffffff', width: 0.012 }

/**
 * Freehand drawing capture, active while the draw tool is open. In
 * eyedropper mode a tap samples the rendered pixel color into the brush.
 */
export function DrawingSurface() {
  const store = useEditorStore()
  const { document } = useEditor()
  const renderer = useRenderer()
  const metrics = useCanvasMetrics()
  const metricsRef = useRef(metrics)
  metricsRef.current = metrics
  const [brush, setBrush] = useUiState<BrushConfig>('draw.brush', DEFAULT_BRUSH)
  const [eyedropper, setEyedropper] = useUiState('draw.eyedropper', false)
  const brushRef = useRef(brush)
  brushRef.current = brush
  const stateRef = useRef({ eyedropper, document, setBrush, setEyedropper })
  stateRef.current = { eyedropper, document, setBrush, setEyedropper }

  const controller = useMemo(
    () => createDrawController(store, () => metricsRef.current, () => brushRef.current),
    [store],
  )

  const gesture = useMemo(() => {
    const sample = async (x: number, y: number) => {
      const m = metricsRef.current
      const s = stateRef.current
      if (!m || !s.eyedropper) return
      const color = await samplePixelColor(renderer, s.document, {
        x: x / m.width,
        y: y / m.height,
      })
      if (color) s.setBrush({ ...brushRef.current, color })
      s.setEyedropper(false)
    }
    const beginOrSample = (x: number, y: number) => {
      if (stateRef.current.eyedropper) {
        void sample(x, y)
      } else {
        controller.begin(x, y)
      }
    }
    return Gesture.Pan()
      .minDistance(0)
      .onStart((e) => {
        'worklet'
        runOnJS(beginOrSample)(e.x, e.y)
      })
      .onUpdate((e) => {
        'worklet'
        runOnJS(controller.move)(e.x, e.y)
      })
      .onFinalize(() => {
        'worklet'
        runOnJS(controller.end)()
      })
  }, [controller, renderer])

  return (
    <GestureDetector gesture={gesture}>
      <Animated.View style={StyleSheet.absoluteFill} />
    </GestureDetector>
  )
}
