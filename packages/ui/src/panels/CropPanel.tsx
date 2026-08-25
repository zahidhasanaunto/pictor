import { useEditor, useEditorStore, type ImageLayerData } from '@pictor/core'
import React from 'react'
import { Pressable, ScrollView, Text, View } from 'react-native'
import { useTheme } from '../theme'
import { Slider } from '../components/Slider'
import { useBaseImageLayer } from './FilterStrip'
import {
  canvasSizeForAspect,
  centeredCropForAspect,
  radiansToStraighten,
  straightenToRadians,
} from './cropMath'

function aspectLabel(aspect: number | 'free'): string {
  if (aspect === 'free') return 'Free'
  const known: Array<[number, string]> = [
    [4 / 5, '4:5'],
    [1, '1:1'],
    [16 / 9, '16:9'],
    [9 / 16, '9:16'],
    [3 / 4, '3:4'],
    [4 / 3, '4:3'],
  ]
  for (const [value, label] of known) {
    if (Math.abs(aspect - value) < 1e-6) return label
  }
  return aspect.toFixed(2)
}

/** Crop tool: aspect presets from the profile, 90° rotate, straighten dial. */
export function CropPanel() {
  const { document, dispatch, profile } = useEditor()
  useEditorStore() // subscribe
  const theme = useTheme()
  const layer = useBaseImageLayer()
  if (!layer) return null
  const data = layer.data as ImageLayerData
  const straighten = data.straighten ?? 0

  const applyAspect = (aspect: number | 'free') => {
    dispatch({ type: 'history/beginBatch', label: 'aspect' })
    dispatch({ type: 'doc/patch', patch: { size: canvasSizeForAspect(document.size, aspect) } })
    if (aspect !== 'free' && data.intrinsic.width > 0) {
      dispatch({
        type: 'layer/patchData',
        id: layer.id,
        patch: { crop: centeredCropForAspect(data.intrinsic, aspect) },
      })
    }
    dispatch({ type: 'history/endBatch' })
  }

  const rotate90 = () => {
    const current = layer.transform.rotation
    dispatch({
      type: 'layer/transform',
      id: layer.id,
      patch: { rotation: current + Math.PI / 2 },
    })
  }

  return (
    <View style={{ backgroundColor: theme.colors.background }}>
      <View style={{ paddingHorizontal: theme.spacing.lg }}>
        <Text style={{ color: theme.colors.textMuted, textAlign: 'center', fontSize: theme.font.sizeSm }}>
          Straighten {Math.round((straighten * 180) / Math.PI)}°
        </Text>
        <Slider
          value={radiansToStraighten(straighten)}
          min={-1}
          max={1}
          centered
          onStart={() => dispatch({ type: 'history/beginBatch', label: 'straighten' })}
          onChange={(v) =>
            dispatch({
              type: 'layer/patchData',
              id: layer.id,
              patch: { straighten: straightenToRadians(v) },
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
        <Pressable
          onPress={rotate90}
          style={{
            paddingHorizontal: theme.spacing.md,
            paddingVertical: theme.spacing.sm,
            borderRadius: theme.radii.md,
            backgroundColor: theme.colors.surface,
          }}
        >
          <Text style={{ color: theme.colors.text, fontSize: theme.font.sizeSm, fontWeight: theme.font.weight }}>
            ⟳ 90°
          </Text>
        </Pressable>
        {profile.aspects.map((aspect, i) => (
          <Pressable
            key={i}
            onPress={() => applyAspect(aspect)}
            style={{
              paddingHorizontal: theme.spacing.md,
              paddingVertical: theme.spacing.sm,
              borderRadius: theme.radii.md,
              backgroundColor: 'transparent',
            }}
          >
            <Text style={{ color: theme.colors.text, fontSize: theme.font.sizeSm, fontWeight: theme.font.weight }}>
              {aspectLabel(aspect)}
            </Text>
          </Pressable>
        ))}
      </ScrollView>
    </View>
  )
}
