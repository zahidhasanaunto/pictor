import {
  moveTiltCenter,
  needsTiltShift,
  rotateTiltBand,
  scaleTiltRadius,
  tiltShiftPatch,
  useEditor,
  type ImageLayerData,
  type TiltShift,
} from '@pictor-sdk/core'
import { useCanvasMetrics } from '@pictor-sdk/skia'
import React, { useMemo, useRef } from 'react'
import { StyleSheet } from 'react-native'
import { Gesture, GestureDetector } from 'react-native-gesture-handler'
import Animated, { useAnimatedStyle, useSharedValue } from 'react-native-reanimated'
import { runOnJS } from 'react-native-worklets'
import { useTargetImageLayer } from '../panels/useTargetImageLayer'

/**
 * Placing the focus region: drag to move it, pinch to size it, twist to turn a
 * band.
 *
 * **Why the blur does not follow the finger.** The focus geometry lives in the
 * document and the shader reads it from there, so updating it per frame would
 * mean dispatching per frame — exactly the React-state-per-frame rule this
 * codebase forbids. Instead the gesture drives a **transient indicator**
 * computed entirely on the UI thread, and commits one normalized value on
 * release inside the tool's batch. That is also what the research pass measured
 * on the reference implementation: no focus ring is drawn persistently, and the
 * indicator appears only during interaction.
 *
 * Composition follows the media surface's rules: `Simultaneous(pan, pinch,
 * rotate)`, never `Exclusive` against a tap — an `Exclusive` gate makes every
 * drag wait for a tap to fail first, which is what made the story surface feel
 * laggy. The origin is captured once when the first recogniser activates, so a
 * second finger landing mid-gesture cannot re-base the interaction on a value
 * it is itself changing.
 */
export function TiltShiftGestureSurface() {
  const { dispatch } = useEditor()
  const layer = useTargetImageLayer()
  const metrics = useCanvasMetrics()
  const tilt = (layer?.data as ImageLayerData | undefined)?.tiltShift
  const active = needsTiltShift(tilt)

  // The value the whole interaction is measured from. A ref, not state: it is
  // read by the commit on the JS thread and never rendered.
  const origin = useRef<TiltShift | null>(null)
  const live = useRef<TiltShift | null>(null)
  live.current = active ? tilt! : null

  const width = metrics?.width ?? 0
  const height = metrics?.height ?? 0

  // Origin geometry in canvas dp, mirrored so the indicator needs no JS.
  const oX = useSharedValue(0)
  const oY = useSharedValue(0)
  const oR = useSharedValue(0)
  const oRot = useSharedValue(0)
  const oLinear = useSharedValue(0)
  const visible = useSharedValue(0)
  // Live totals from each recogniser. Every one reports its own running total
  // against the origin, so they combine without accumulating.
  const dx = useSharedValue(0)
  const dy = useSharedValue(0)
  const pinch = useSharedValue(1)
  const twist = useSharedValue(0)
  const activeCount = useSharedValue(0)

  const capture = useMemo(
    () => () => {
      const from = live.current
      if (!from || origin.current) return
      origin.current = from
      oX.value = from.x * width
      oY.value = from.y * height
      oR.value = from.radius * width
      oRot.value = from.rotation
      oLinear.value = from.mode === 'linear' ? 1 : 0
    },
    [width, height, oX, oY, oR, oRot, oLinear],
  )

  const commit = useMemo(
    () => (tx: number, ty: number, scale: number, rotation: number) => {
      const from = origin.current
      origin.current = null
      if (!from || !layer || width <= 0 || height <= 0) return
      // Each transform applied once, from the captured origin.
      let next = moveTiltCenter(from, tx / width, ty / height)
      next = scaleTiltRadius({ ...next, radius: from.radius, feather: from.feather }, scale)
      next = rotateTiltBand({ ...next, rotation: from.rotation }, rotation)
      dispatch({
        type: 'layer/patchData',
        id: layer.id,
        patch: tiltShiftPatch(next) as unknown as Record<string, unknown>,
      })
    },
    [dispatch, layer, width, height],
  )

  const gesture = useMemo(() => {
    const begin = () => {
      'worklet'
      activeCount.value += 1
      visible.value = 1
      runOnJS(capture)()
    }
    /** Commit once, when the last recogniser lets go. */
    const end = () => {
      'worklet'
      activeCount.value = Math.max(0, activeCount.value - 1)
      if (activeCount.value > 0) return
      visible.value = 0
      runOnJS(commit)(dx.value, dy.value, pinch.value, twist.value)
      dx.value = 0
      dy.value = 0
      pinch.value = 1
      twist.value = 0
    }

    const pan = Gesture.Pan()
      .enabled(active)
      .onStart(begin)
      .onUpdate((e) => {
        'worklet'
        dx.value = e.translationX
        dy.value = e.translationY
      })
      .onFinalize(end)

    const pinchGesture = Gesture.Pinch()
      .enabled(active)
      .onStart(begin)
      .onUpdate((e) => {
        'worklet'
        pinch.value = e.scale
      })
      .onFinalize(end)

    const rotation = Gesture.Rotation()
      .enabled(active)
      .onStart(begin)
      .onUpdate((e) => {
        'worklet'
        twist.value = e.rotation
      })
      .onFinalize(end)

    return Gesture.Simultaneous(pan, pinchGesture, rotation)
  }, [active, capture, commit, activeCount, visible, dx, dy, pinch, twist])

  // The indicator, entirely on the UI thread — no dispatch, no re-render, and
  // no JS hop per frame.
  const ringStyle = useAnimatedStyle(() => {
    const r = Math.max(1, oR.value * pinch.value)
    const cx = oX.value + dx.value
    const cy = oY.value + dy.value
    const band = oLinear.value > 0.5
    return {
      opacity: visible.value,
      left: band ? -width : cx - r,
      top: cy - r,
      width: band ? width * 3 : r * 2,
      height: r * 2,
      borderRadius: band ? 0 : r,
      transform: [{ rotate: `${oRot.value + twist.value}rad` }],
    }
  })

  if (!active) return null
  return (
    <GestureDetector gesture={gesture}>
      <Animated.View style={StyleSheet.absoluteFill}>
        {/* Drawn here, in React Native, never inside renderDocument — so no
            editing chrome can reach an export. */}
        <Animated.View pointerEvents="none" style={[styles.ring, ringStyle]} />
      </Animated.View>
    </GestureDetector>
  )
}

const styles = StyleSheet.create({
  ring: {
    position: 'absolute',
    borderWidth: 1.5,
    borderColor: 'rgba(255,255,255,0.9)',
  },
})
