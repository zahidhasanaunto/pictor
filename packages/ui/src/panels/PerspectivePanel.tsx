import {
  needsPerspective,
  perspectivePatch,
  useEditor,
  MAX_PERSPECTIVE_DEGREES,
  type ImageLayerData,
  type Perspective,
} from '@pictor-sdk/core'
import React, { useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { Slider } from '../components/Slider'
import { useTheme } from '../theme'
import { useTargetImageLayer } from './useTargetImageLayer'

/**
 * Geometry: vertical keystone, straighten, horizontal keystone.
 *
 * One control shared by all three, because they are one family — the research
 * pass found the reference driving exactly these three from a single dial, and
 * that observation is what justified a single unified cover calculation rather
 * than multiplying separate zooms.
 *
 * Values read in **degrees**, as measured, and each mode carries an inline
 * reset that clears only itself.
 */

/** Straighten shares the perspective range here, so one slider serves all three. */
const MAX_STRAIGHTEN_DEGREES = MAX_PERSPECTIVE_DEGREES

const MODES = [
  { key: 'vertical', label: 'Vertical' },
  { key: 'straighten', label: 'Straighten' },
  { key: 'horizontal', label: 'Horizontal' },
] as const

type ModeKey = (typeof MODES)[number]['key']

const toRadians = (degrees: number) => (degrees * Math.PI) / 180
const toDegrees = (radians: number) => (radians * 180) / Math.PI

export function PerspectivePanel() {
  const { dispatch } = useEditor()
  const theme = useTheme()
  const layer = useTargetImageLayer()
  const [mode, setMode] = useState<ModeKey>('vertical')

  if (!layer) return null
  const data = layer.data as ImageLayerData
  const perspective: Perspective = data.perspective ?? { vertical: 0, horizontal: 0 }
  const straightenDegrees = toDegrees(data.straighten ?? 0)

  /** Every mode expressed as degrees, so one slider can drive all three. */
  const degreesOf = (key: ModeKey): number =>
    key === 'straighten'
      ? straightenDegrees
      : perspective[key] * MAX_PERSPECTIVE_DEGREES

  const setDegrees = (key: ModeKey, degrees: number) => {
    if (key === 'straighten') {
      return dispatch({
        type: 'layer/patchData',
        id: layer.id,
        patch: { straighten: degrees === 0 ? undefined : toRadians(degrees) } as unknown as Record<
          string,
          unknown
        >,
      })
    }
    const next: Perspective = { ...perspective, [key]: degrees / MAX_PERSPECTIVE_DEGREES }
    dispatch({
      type: 'layer/patchData',
      id: layer.id,
      // `perspectivePatch` deletes the key when both axes reach zero, so
      // straightening a correction back out leaves nothing serialized.
      patch: perspectivePatch(needsPerspective(next) ? next : undefined) as unknown as Record<
        string,
        unknown
      >,
    })
  }

  const value = degreesOf(mode)
  const max = mode === 'straighten' ? MAX_STRAIGHTEN_DEGREES : MAX_PERSPECTIVE_DEGREES

  return (
    <View style={{ backgroundColor: theme.colors.background, paddingBottom: theme.spacing.md }}>
      <View
        style={{
          flexDirection: 'row',
          justifyContent: 'center',
          gap: theme.spacing.sm,
          paddingVertical: theme.spacing.sm,
        }}
      >
        {MODES.map(({ key, label }) => {
          const selected = key === mode
          const degrees = degreesOf(key)
          const set = Math.abs(degrees) > 0.05
          return (
            <Pressable
              key={key}
              accessibilityRole="button"
              accessibilityLabel={`${label} correction`}
              onPress={() => setMode(key)}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 6,
                paddingHorizontal: theme.spacing.sm,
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
                {/* A pill showing the value with its unit once set — the
                    affordance the research pass measured. */}
                {set ? `${label} ${degrees.toFixed(1)}°` : label}
              </Text>
              {set ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Reset ${label.toLowerCase()}`}
                  onPress={() => setDegrees(key, 0)}
                  hitSlop={8}
                >
                  <Text style={{ color: theme.colors.text, fontSize: theme.font.sizeSm }}>✕</Text>
                </Pressable>
              ) : null}
            </Pressable>
          )
        })}
      </View>

      <View style={{ paddingHorizontal: theme.spacing.lg }}>
        <Slider
          value={value}
          min={-max}
          max={max}
          centered
          testID={`perspective-${mode}`}
          valueLabel={`${value > 0 ? '+' : ''}${value.toFixed(1)}°`}
          onStart={() => dispatch({ type: 'history/beginBatch', label: `perspective-${mode}` })}
          onChange={(v) => setDegrees(mode, v)}
          onEnd={() => dispatch({ type: 'history/endBatch' })}
        />
      </View>
    </View>
  )
}
