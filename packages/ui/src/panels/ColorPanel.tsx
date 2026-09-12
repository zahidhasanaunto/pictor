import {
  isInertTint,
  tintPatch,
  useEditor,
  type ColorTint,
  type ImageLayerData,
} from '@pictor-sdk/core'
import React, { useState } from 'react'
import { Pressable, ScrollView, Text, View } from 'react-native'
import { Slider } from '../components/Slider'
import { useTheme } from '../theme'
import { useTargetImageLayer } from './useTargetImageLayer'

/**
 * Split toning: a colour cast on the shadows, another on the highlights.
 *
 * Two ends, each with a palette and a strength. They are edited one at a time
 * because they are genuinely independent — the render masks confine each to its
 * own end of the tonal range — so showing both at once would suggest an
 * interaction that does not exist.
 *
 * The strength slider is one-directional and rests at zero, like Lux: a cast
 * has an amount, not a direction.
 */

/**
 * Our own palette — eight hues spread around the wheel at a muted saturation.
 *
 * Deliberately not anyone else's swatch set. Muted rather than pure because a
 * fully saturated cast at any usable strength reads as a colour error; these
 * still shift the grade decisively at strength 1.
 */
export const TINT_SWATCHES: readonly string[] = [
  '#1f8a8a',
  '#2f6fd0',
  '#7a5cd0',
  '#c04a9e',
  '#c8443c',
  '#d99038',
  '#8a9a3f',
  '#3f9a6a',
]

const ENDS = [
  { key: 'shadows', label: 'Shadows' },
  { key: 'highlights', label: 'Highlights' },
] as const

/** Strength given to a colour picked while the end has none yet. */
const INITIAL_STRENGTH = 0.5

export function ColorPanel() {
  const { dispatch } = useEditor()
  const theme = useTheme()
  const layer = useTargetImageLayer()
  const [end, setEnd] = useState<'shadows' | 'highlights'>('shadows')

  if (!layer) return null
  const data = layer.data as ImageLayerData
  const tint: ColorTint | undefined = data.color.tinting?.[end]
  const active = isInertTint(tint) ? undefined : tint

  const patch = (next: ColorTint | undefined) =>
    dispatch({
      type: 'layer/patchData',
      id: layer.id,
      patch: { color: tintPatch(end, next) } as unknown as Record<string, unknown>,
    })

  /** Picking the colour already applied clears this end — tap again to undo it. */
  const pick = (color: string) =>
    patch(
      active?.color === color
        ? undefined
        : { color, strength: active?.strength ?? INITIAL_STRENGTH },
    )

  return (
    <View style={{ backgroundColor: theme.colors.background, paddingBottom: theme.spacing.md }}>
      <View
        style={{
          flexDirection: 'row',
          justifyContent: 'center',
          gap: theme.spacing.md,
          paddingTop: theme.spacing.sm,
        }}
      >
        {ENDS.map(({ key, label }) => {
          const selected = key === end
          const set = !isInertTint(data.color.tinting?.[key])
          return (
            <Pressable
              key={key}
              accessibilityRole="button"
              accessibilityLabel={`Tint ${label.toLowerCase()}`}
              onPress={() => setEnd(key)}
              style={{
                paddingHorizontal: theme.spacing.md,
                paddingVertical: 6,
                borderRadius: theme.radii.sm,
                borderWidth: 1,
                borderColor: selected ? theme.colors.accent : 'transparent',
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
                {set ? ' •' : ''}
              </Text>
            </Pressable>
          )
        })}
      </View>

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ gap: theme.spacing.sm, paddingHorizontal: theme.spacing.lg, paddingVertical: theme.spacing.md }}
        style={{ flexGrow: 0 }}
      >
        {TINT_SWATCHES.map((color) => (
          <Pressable
            key={color}
            accessibilityRole="button"
            accessibilityLabel={`Tint ${end} ${color}`}
            onPress={() => pick(color)}
            style={{
              width: 40,
              height: 40,
              borderRadius: 20,
              backgroundColor: color,
              borderWidth: active?.color === color ? 3 : 1,
              borderColor: active?.color === color ? theme.colors.text : theme.colors.track,
            }}
          />
        ))}
      </ScrollView>

      <View style={{ paddingHorizontal: theme.spacing.lg }}>
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'center',
            gap: theme.spacing.sm,
            minHeight: 28,
          }}
        >
          <Text style={{ color: theme.colors.textMuted, fontSize: theme.font.sizeSm }}>
            {active ? `Strength ${Math.round(active.strength * 100)}` : 'Pick a colour'}
          </Text>
          {active ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Reset ${end} tint`}
              onPress={() => patch(undefined)}
              hitSlop={8}
              style={{
                paddingHorizontal: theme.spacing.sm,
                paddingVertical: 2,
                borderRadius: theme.radii.sm,
                borderWidth: 1,
                borderColor: theme.colors.track,
              }}
            >
              <Text style={{ color: theme.colors.text, fontSize: theme.font.sizeSm }}>Reset</Text>
            </Pressable>
          ) : null}
        </View>
        <Slider
          value={active?.strength ?? 0}
          min={0}
          max={1}
          centered={false}
          testID="tint-strength"
          disabled={!active}
          valueLabel={`${Math.round((active?.strength ?? 0) * 100)}`}
          onStart={() => dispatch({ type: 'history/beginBatch', label: `tint-${end}` })}
          onChange={(strength) => {
            if (!active) return
            patch({ color: active.color, strength })
          }}
          onEnd={() => dispatch({ type: 'history/endBatch' })}
        />
      </View>
    </View>
  )
}
