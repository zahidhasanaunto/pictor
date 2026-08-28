import React, { useMemo, useRef } from 'react'
import { Text, View } from 'react-native'
import { Gesture, GestureDetector } from 'react-native-gesture-handler'
import Animated from 'react-native-reanimated'
import { runOnJS } from 'react-native-worklets'
import { useTheme } from '../theme'

/** The straighten dial: a value in -1..1 and the callbacks bracketing a drag. */
export interface StraightenRulerProps {
  value: number
  min?: number
  max?: number
  onStart?: () => void
  onChange(value: number): void
  onEnd?: () => void
}

const PX_PER_DEGREE = 60

/** Fine, zero-snapping ruler for angle correction. Values are degrees. */
export function StraightenRuler({ value, min = -45, max = 45, onStart, onChange, onEnd }: StraightenRulerProps) {
  const theme = useTheme()
  const start = useRef(value)
  const current = useRef(value)
  current.current = value
  const handlers = useMemo(() => ({
    begin: () => { start.current = current.current; onStart?.() },
    update: (translationX: number) => {
      const raw = Math.min(max, Math.max(min, start.current - translationX / PX_PER_DEGREE))
      onChange(Math.abs(raw) < 0.15 ? 0 : raw)
    },
    finish: () => onEnd?.(),
  }), [min, max, onStart, onChange, onEnd])
  const gesture = useMemo(() => Gesture.Pan()
    .onStart(() => { 'worklet'; runOnJS(handlers.begin)() })
    .onUpdate((event) => { 'worklet'; runOnJS(handlers.update)(event.translationX) })
    .onFinalize(() => { 'worklet'; runOnJS(handlers.finish)() }), [handlers])

  const rounded = Math.round(value * 10) / 10
  return (
    <GestureDetector gesture={gesture}>
      <Animated.View style={{ height: 76, overflow: 'hidden', justifyContent: 'flex-end' }}>
        <View style={{ position: 'absolute', top: 0, alignSelf: 'center', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 12, backgroundColor: theme.colors.surface }}>
          <Text style={{ color: theme.colors.text, fontSize: theme.font.sizeSm }}>{rounded.toFixed(1)}°</Text>
        </View>
        <View style={{ height: 34, flexDirection: 'row', justifyContent: 'center', alignItems: 'flex-end', gap: 8 }}>
          {Array.from({ length: 31 }, (_, index) => {
            const offset = index - 15
            const major = offset % 5 === 0
            return <View key={offset} style={{ width: 1, height: major ? 22 : 11, backgroundColor: offset === 0 ? theme.colors.accent : theme.colors.textMuted }} />
          })}
        </View>
        <View style={{ position: 'absolute', bottom: 0, left: '50%', width: 2, height: 30, backgroundColor: theme.colors.accent }} />
      </Animated.View>
    </GestureDetector>
  )
}
