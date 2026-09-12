import {
  createTiltShift,
  needsTiltShift,
  tiltShiftPatch,
  useEditor,
  MAX_TILT_BLUR,
  MAX_TILT_FEATHER,
  MAX_TILT_RADIUS,
  type ImageLayerData,
  type TiltShift,
} from '@pictor-sdk/core'
import React from 'react'
import { Pressable, Text, View } from 'react-native'
import { Slider } from '../components/Slider'
import { useTheme } from '../theme'
import { useTargetImageLayer } from './useTargetImageLayer'

/**
 * Selective focus: Off · Radial · Linear, then the shape of the region.
 *
 * The mode row is explicit rather than implied by a non-zero blur, because the
 * research pass measured it that way and because "off" needs to be reachable
 * without dragging a slider back to exactly zero.
 *
 * Position and size are set by dragging on the canvas, not here — see
 * `TiltShiftGestureSurface`. The sliders cover what a gesture cannot express.
 */

const MODES = [
  { key: 'off', label: 'Off' },
  { key: 'radial', label: 'Radial' },
  { key: 'linear', label: 'Linear' },
] as const

export function TiltShiftPanel() {
  const { dispatch } = useEditor()
  const theme = useTheme()
  const layer = useTargetImageLayer()

  if (!layer) return null
  const data = layer.data as ImageLayerData
  const tilt = needsTiltShift(data.tiltShift) ? data.tiltShift! : undefined
  const mode = tilt?.mode ?? 'off'

  const patch = (next: TiltShift | undefined) =>
    dispatch({
      type: 'layer/patchData',
      id: layer.id,
      patch: tiltShiftPatch(next) as unknown as Record<string, unknown>,
    })

  /**
   * Switching mode keeps the region where the user put it.
   *
   * Only the shape changes; re-centring on every mode tap would throw away
   * positioning work for no reason.
   */
  const setMode = (key: (typeof MODES)[number]['key']) => {
    if (key === 'off') return patch(undefined)
    patch(tilt ? { ...tilt, mode: key } : createTiltShift(key))
  }

  const set = (over: Partial<TiltShift>) => tilt && patch({ ...tilt, ...over })

  const sliders: Array<{ key: keyof TiltShift; label: string; max: number }> = [
    { key: 'blur', label: 'Blur', max: MAX_TILT_BLUR },
    { key: 'radius', label: 'Size', max: MAX_TILT_RADIUS },
    { key: 'feather', label: 'Feather', max: MAX_TILT_FEATHER },
  ]

  return (
    <View style={{ backgroundColor: theme.colors.background, paddingBottom: theme.spacing.md }}>
      <View
        style={{
          flexDirection: 'row',
          justifyContent: 'center',
          gap: theme.spacing.md,
          paddingVertical: theme.spacing.sm,
        }}
      >
        {MODES.map(({ key, label }) => {
          const selected = key === mode
          return (
            <Pressable
              key={key}
              accessibilityRole="button"
              accessibilityLabel={`Tilt shift ${label.toLowerCase()}`}
              onPress={() => setMode(key)}
              style={{
                paddingHorizontal: theme.spacing.md,
                paddingVertical: 6,
                borderRadius: theme.radii.sm,
                borderWidth: 1,
                borderColor: selected ? theme.colors.accent : theme.colors.track,
              }}
            >
              <Text
                style={{
                  color: selected ? theme.colors.accent : theme.colors.textMuted,
                  fontSize: theme.font.sizeSm,
                  fontWeight: theme.font.weight,
                }}
              >
                {label}
              </Text>
            </Pressable>
          )
        })}
      </View>

      <View style={{ paddingHorizontal: theme.spacing.lg }}>
        <Text
          style={{
            color: theme.colors.textMuted,
            textAlign: 'center',
            fontSize: theme.font.sizeSm,
            minHeight: 20,
          }}
        >
          {tilt ? 'Drag on the photo to place the focus' : 'Off'}
        </Text>
        {sliders.map(({ key, label, max }) => {
          const value = (tilt?.[key] as number | undefined) ?? 0
          return (
            <View key={key}>
              <Text style={{ color: theme.colors.textMuted, fontSize: theme.font.sizeSm }}>
                {label} {tilt ? Math.round((value / max) * 100) : ''}
              </Text>
              <Slider
                value={value}
                min={0}
                max={max}
                centered={false}
                testID={`tilt-${key}`}
                disabled={!tilt}
                onStart={() => dispatch({ type: 'history/beginBatch', label: `tilt-${key}` })}
                onChange={(v) => set({ [key]: v } as Partial<TiltShift>)}
                onEnd={() => dispatch({ type: 'history/endBatch' })}
              />
            </View>
          )
        })}
      </View>
    </View>
  )
}
