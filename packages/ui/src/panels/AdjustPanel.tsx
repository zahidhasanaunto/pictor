import { useEditor, useEditorStore, type Adjustments, type ImageLayerData } from '@pictor/core'
import React, { useState } from 'react'
import { Pressable, ScrollView, Text, View } from 'react-native'
import { useTheme } from '../theme'
import { Slider } from '../components/Slider'
import { useBaseImageLayer } from './FilterStrip'

const LABELS: Record<string, string> = {
  brightness: 'Brightness',
  contrast: 'Contrast',
  saturation: 'Saturation',
  warmth: 'Warmth',
  tint: 'Tint',
  exposure: 'Exposure',
  highlights: 'Highlights',
  shadows: 'Shadows',
  fade: 'Fade',
  structure: 'Structure',
  sharpen: 'Sharpen',
  grain: 'Grain',
  vignette: 'Vignette',
}

/**
 * The Adjust tab: the 13 tools from profile/registry order, one centred
 * slider with a detent at 0 (a 0 adjustment is a provable render no-op).
 */
export function AdjustPanel() {
  const { dispatch } = useEditor()
  const store = useEditorStore()
  const theme = useTheme()
  const layer = useBaseImageLayer()
  const keys = store.registry.adjustments
  const [activeKey, setActiveKey] = useState(keys[0] ?? 'brightness')

  if (!layer) return null
  const adjustments: Adjustments = (layer.data as ImageLayerData).color.adjustments ?? {}
  const value = adjustments[activeKey] ?? 0

  return (
    <View style={{ backgroundColor: theme.colors.background }}>
      <View style={{ paddingHorizontal: theme.spacing.lg }}>
        <Text
          style={{
            color: theme.colors.textMuted,
            textAlign: 'center',
            fontSize: theme.font.sizeSm,
          }}
        >
          {LABELS[activeKey] ?? activeKey} {value === 0 ? '' : (value > 0 ? '+' : '') + Math.round(value * 100)}
        </Text>
        <Slider
          value={value}
          min={-1}
          max={1}
          centered
          valueLabel={`${value > 0 ? '+' : ''}${Math.round(value * 100)}`}
          onStart={() => dispatch({ type: 'history/beginBatch', label: activeKey })}
          onChange={(v) =>
            dispatch({
              type: 'layer/patchData',
              id: layer.id,
              patch: { color: { adjustments: { [activeKey]: v } } },
            })
          }
          onEnd={() => dispatch({ type: 'history/endBatch' })}
        />
      </View>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ gap: theme.spacing.sm, padding: theme.spacing.md }}
        style={{ flexGrow: 0 }}
      >
        {keys.map((key) => {
          const touched = (adjustments[key] ?? 0) !== 0
          const active = key === activeKey
          return (
            <Pressable
              key={key}
              onPress={() => setActiveKey(key)}
              style={{ alignItems: 'center', gap: 6, width: 76 }}
            >
              <View style={{ width: 48, height: 48, borderRadius: 24, borderWidth: 1, borderColor: active ? theme.colors.accent : theme.colors.textMuted, backgroundColor: active ? theme.colors.surface : 'transparent', alignItems: 'center', justifyContent: 'center' }}>
                <Text style={{ color: active ? theme.colors.accent : theme.colors.text, fontSize: 18 }}>
                  {(LABELS[key] ?? key).slice(0, 1)}
                </Text>
              </View>
              <Text
                style={{
                  color: active ? theme.colors.accent : touched ? theme.colors.text : theme.colors.textMuted,
                  fontSize: theme.font.sizeSm,
                  fontWeight: theme.font.weight,
                }}
              >
                {LABELS[key] ?? key}
                {touched ? ' •' : ''}
              </Text>
            </Pressable>
          )
        })}
      </ScrollView>
    </View>
  )
}
