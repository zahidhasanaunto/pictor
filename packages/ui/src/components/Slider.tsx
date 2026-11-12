import React, { useMemo, useRef, useState } from 'react'
import { Text, View, type LayoutChangeEvent } from 'react-native'
import { Gesture, GestureDetector } from 'react-native-gesture-handler'
import Animated from 'react-native-reanimated'
import { runOnJS } from 'react-native-worklets'
import { useTheme } from '../theme'

/**
 * A slider's value and range.
 *
 * `centered` is the adjustment shape — `-1..1` resting in the middle with a
 * detent at zero. A quantity with no meaningful negative (Lux, tint strength,
 * blur) uses `min: 0` and `centered: false` instead, which is the control shape
 * measured on the reference editor.
 */
export interface SliderProps {
  /** -1..1 when centered, 0..1 otherwise */
  value: number
  min?: number
  max?: number
  /** show a centre detent and snap to 0 within ±0.05 (adjustment sliders) */
  centered?: boolean
  onStart?: () => void
  onChange: (value: number) => void
  onEnd?: () => void
  testID?: string
  /** Floating value label shown above the thumb. */
  valueLabel?: string
  /**
   * Inert and dimmed. For a control whose value has nothing meaningful to
   * write yet — dragging it would record something untrue.
   */
  disabled?: boolean
}

/** Snap a centered slider value into its detent. Pure — unit tested. */
export function applyDetent(value: number, centered: boolean, width = 0.05): number {
  if (centered && Math.abs(value) < width) return 0
  return value
}

/** Dependency-free horizontal slider with an optional centre detent. */
export function Slider({
  value,
  min = -1,
  max = 1,
  centered = true,
  onStart,
  onChange,
  onEnd,
  testID,
  valueLabel,
  disabled = false,
}: SliderProps) {
  const theme = useTheme()
  const [width, setWidth] = useState(0)
  const widthRef = useRef(0)
  const startValue = useRef(value)
  const valueRef = useRef(value)
  valueRef.current = value

  const onLayout = (e: LayoutChangeEvent) => {
    const next = e.nativeEvent.layout.width
    widthRef.current = next
    setWidth((previous) => (previous === next ? previous : next))
  }

  const handlers = useMemo(() => {
    const begin = () => {
      startValue.current = valueRef.current
      onStart?.()
    }
    const update = (tx: number) => {
      const w = widthRef.current
      if (w === 0) return
      const range = max - min
      const raw = startValue.current + (tx / w) * range
      const clamped = Math.min(max, Math.max(min, raw))
      onChange(applyDetent(clamped, centered && min < 0))
    }
    const finish = () => onEnd?.()
    return { begin, update, finish }
  }, [min, max, centered, onChange, onStart, onEnd])

  const gesture = useMemo(
    () =>
      Gesture.Pan()
        .enabled(!disabled)
        .onStart(() => {
          'worklet'
          runOnJS(handlers.begin)()
        })
        .onUpdate((e) => {
          'worklet'
          runOnJS(handlers.update)(e.translationX)
        })
        .onFinalize(() => {
          'worklet'
          runOnJS(handlers.finish)()
        }),
    [handlers, disabled],
  )

  const t = (value - min) / (max - min)
  const thumbX = width * t

  return (
    <GestureDetector gesture={gesture}>
      <Animated.View
        testID={testID}
        onLayout={onLayout}
        style={{
          height: valueLabel ? 58 : 36,
          justifyContent: 'flex-end',
          paddingBottom: 9,
          opacity: disabled ? 0.4 : 1,
        }}
      >
        {valueLabel ? (
          <View
            pointerEvents="none"
            style={{
              position: 'absolute',
              top: 0,
              left: Math.max(0, Math.min(width - 44, thumbX - 22)),
              width: 44,
              alignItems: 'center',
              paddingVertical: 3,
              borderRadius: 10,
              backgroundColor: theme.colors.surface,
            }}
          >
            <Text style={{ color: theme.colors.text, fontSize: theme.font.sizeSm }}>{valueLabel}</Text>
          </View>
        ) : null}
        <View style={{ height: 2, borderRadius: 1, backgroundColor: theme.colors.track }} />
        <View
          style={{
            position: 'absolute',
            bottom: 9,
            left: centered && min < 0 ? Math.min(width / 2, thumbX) : 0,
            width: centered && min < 0 ? Math.abs(thumbX - width / 2) : thumbX,
            height: 2,
            borderRadius: 1,
            backgroundColor: theme.colors.accent,
          }}
        />
        {centered && min < 0 ? (
          <View
            style={{
              position: 'absolute',
              left: width / 2 - 1,
              width: 2,
              height: 10,
              backgroundColor: theme.colors.textMuted,
            }}
          />
        ) : null}
        <View
          style={{
            position: 'absolute',
            bottom: 1,
            left: Math.max(0, Math.min(width - 18, thumbX - 9)),
            width: 18,
            height: 18,
            borderRadius: 9,
            backgroundColor: theme.colors.thumb,
          }}
        />
      </Animated.View>
    </GestureDetector>
  )
}
