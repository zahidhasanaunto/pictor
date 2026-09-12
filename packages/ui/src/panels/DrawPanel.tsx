import { type Stroke } from '@pictor-sdk/core'
import React from 'react'
import { Pressable, ScrollView, Text, View } from 'react-native'
import { DEFAULT_BRUSH } from '../gestures/DrawingSurface'
import { type BrushConfig } from '../gestures/drawController'
import { useTheme } from '../theme'
import { useUiState } from '../uiState'
import { Slider } from '../components/Slider'

const BRUSHES: Array<{ id: Stroke['brush']; label: string }> = [
  { id: 'pen', label: 'Pen' },
  { id: 'marker', label: 'Marker' },
  { id: 'neon', label: 'Neon' },
  { id: 'highlighter', label: 'Highlight' },
  { id: 'eraser', label: 'Eraser' },
]

const SWATCHES = [
  '#ffffff', '#000000', '#ed4956', '#ffb43b', '#ffe25c',
  '#78de85', '#4dc4ff', '#3897f0', '#a15fed', '#d977b1',
]

/** Draw tab: brush picker, color swatches + eyedropper, width slider. */
export function DrawPanel() {
  const theme = useTheme()
  const [brush, setBrush] = useUiState<BrushConfig>('draw.brush', DEFAULT_BRUSH)
  const [eyedropper, setEyedropper] = useUiState('draw.eyedropper', false)

  return (
    <View style={{ backgroundColor: theme.colors.background }}>
      <View style={{ paddingHorizontal: theme.spacing.lg }}>
        <Slider
          value={brush.width}
          min={0.002}
          max={0.06}
          centered={false}
          onChange={(width) => setBrush({ ...brush, width })}
        />
      </View>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ gap: theme.spacing.sm, paddingHorizontal: theme.spacing.md, alignItems: 'center' }}
        style={{ flexGrow: 0 }}
      >
        <Pressable
          onPress={() => setEyedropper(!eyedropper)}
          style={{
            width: 28,
            height: 28,
            borderRadius: 14,
            borderWidth: 2,
            borderColor: eyedropper ? theme.colors.accent : theme.colors.textMuted,
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <Text style={{ color: theme.colors.text, fontSize: 13 }}>💧</Text>
        </Pressable>
        {SWATCHES.map((color) => (
          <Pressable
            key={color}
            onPress={() => setBrush({ ...brush, color })}
            style={{
              width: 26,
              height: 26,
              borderRadius: 13,
              backgroundColor: color,
              borderWidth: brush.color === color ? 3 : 1,
              borderColor: brush.color === color ? theme.colors.accent : theme.colors.track,
            }}
          />
        ))}
      </ScrollView>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ gap: theme.spacing.sm, padding: theme.spacing.md }}
        style={{ flexGrow: 0 }}
      >
        {BRUSHES.map((b) => (
          <Pressable
            key={b.id}
            onPress={() => setBrush({ ...brush, brush: b.id })}
            style={{
              paddingHorizontal: theme.spacing.md,
              paddingVertical: theme.spacing.sm,
              borderRadius: theme.radii.md,
              backgroundColor: brush.brush === b.id ? theme.colors.surface : 'transparent',
            }}
          >
            <Text
              style={{
                color: brush.brush === b.id ? theme.colors.accent : theme.colors.text,
                fontSize: theme.font.sizeSm,
                fontWeight: theme.font.weight,
              }}
            >
              {b.label}
            </Text>
          </Pressable>
        ))}
      </ScrollView>
    </View>
  )
}
