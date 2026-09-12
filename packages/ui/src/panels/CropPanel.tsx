import {
  cropFitScale,
  flipPatch,
  isFlipped,
  useEditor,
  useEditorStore,
  type FlipAxis,
  type ImageLayerData,
} from '@pictor-sdk/core'
import React from 'react'
import { Pressable, ScrollView, Text, View } from 'react-native'
import { useTheme } from '../theme'
import { StraightenRuler } from '../components/StraightenRuler'
import { useTargetImageLayer } from './useTargetImageLayer'
import {
  canvasSizeForAspect,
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
  const layer = useTargetImageLayer()
  if (!layer) return null
  const data = layer.data as ImageLayerData
  const straighten = data.straighten ?? 0

  const applyAspect = (aspect: number | 'free') => {
    const nextSize = canvasSizeForAspect(document.size, aspect)
    dispatch({ type: 'history/beginBatch', label: 'aspect' })
    dispatch({ type: 'doc/patch', patch: { size: nextSize } })
    dispatch({ type: 'layer/patchData', id: layer.id, patch: { crop: undefined } })
    dispatch({
      type: 'layer/transform',
      id: layer.id,
      patch: {
        x: 0.5,
        y: 0.5,
        scale: cropFitScale(data.intrinsic, nextSize, profile.interaction?.crop?.fit ?? 'contain'),
      },
    })
    dispatch({ type: 'history/endBatch' })
  }

  const rotate90 = () => {
    const current = layer.transform.rotation
    const rotation = current + Math.PI / 2
    dispatch({
      type: 'layer/transform',
      id: layer.id,
      patch: {
        rotation,
        x: 0.5,
        y: 0.5,
        scale: cropFitScale(data.intrinsic, document.size, profile.interaction?.crop?.fit ?? 'contain', rotation),
      },
    })
  }

  /**
   * Mirror the photo on one axis.
   *
   * No batch of its own: the crop tool session already opened one, so a flip
   * joins that session's single undo entry and Cancel rolls it back with the
   * rest. Only the flip flag changes — the crop window, straighten, position
   * and scale are all left alone, and hit-testing follows because it reads the
   * same flag the renderer does.
   */
  const flip = (axis: FlipAxis) =>
    dispatch({
      type: 'layer/transform',
      id: layer.id,
      patch: flipPatch(layer.transform, axis),
    })

  return (
    <View style={{ backgroundColor: theme.colors.background }}>
      <View style={{ paddingHorizontal: theme.spacing.lg }}>
        <StraightenRuler
          value={(straighten * 180) / Math.PI}
          min={-45}
          max={45}
          onStart={() => dispatch({ type: 'history/beginBatch', label: 'straighten' })}
          onChange={(v) =>
            dispatch({
              type: 'layer/patchData',
              id: layer.id,
              patch: { straighten: (v * Math.PI) / 180 },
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
          accessibilityRole="button"
          accessibilityLabel="Rotate 90 degrees"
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
        {(['horizontal', 'vertical'] as const).map((axis) => {
          const on = isFlipped(layer.transform, axis)
          return (
            <Pressable
              key={axis}
              accessibilityRole="button"
              accessibilityLabel={`Flip ${axis}`}
              accessibilityState={{ selected: on }}
              onPress={() => flip(axis)}
              style={{
                paddingHorizontal: theme.spacing.md,
                paddingVertical: theme.spacing.sm,
                borderRadius: theme.radii.md,
                backgroundColor: theme.colors.surface,
                borderWidth: 1,
                borderColor: on ? theme.colors.accent : 'transparent',
              }}
            >
              <Text
                style={{
                  color: on ? theme.colors.accent : theme.colors.text,
                  fontSize: theme.font.sizeSm,
                  fontWeight: theme.font.weight,
                }}
              >
                {axis === 'horizontal' ? '⇋' : '⇅'}
              </Text>
            </Pressable>
          )
        })}
        {profile.aspects.map((aspect, i) => (
          <Pressable
            key={i}
            onPress={() => applyAspect(aspect)}
            style={{
              width: 58,
              height: 48,
              borderRadius: theme.radii.md,
              borderWidth: 1,
              borderColor: theme.colors.textMuted,
              backgroundColor: 'transparent',
              alignItems: 'center',
              justifyContent: 'center',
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
