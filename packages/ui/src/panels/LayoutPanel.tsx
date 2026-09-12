import { useEditor } from '@pictor-sdk/core'
import React from 'react'
import { Pressable, ScrollView, Text } from 'react-native'
import { useTheme } from '../theme'
import { cellToTransformPatch, layoutCells, type LayoutPreset } from './layoutMath'

const PRESETS: Array<{ id: LayoutPreset; label: string }> = [
  { id: '1', label: 'Single' },
  { id: '2v', label: '2 rows' },
  { id: '2h', label: '2 cols' },
  { id: '3v', label: '3 rows' },
  { id: '4grid', label: 'Grid' },
]

/** Layout grids: snap the image layers into the chosen arrangement. */
export function LayoutPanel() {
  const { document, dispatch } = useEditor()
  const theme = useTheme()

  const apply = (preset: LayoutPreset) => {
    const cells = layoutCells(preset, document.size)
    const images = document.layers.filter((l) => l.type === 'image')
    dispatch({ type: 'history/beginBatch', label: 'layout' })
    images.slice(0, cells.length).forEach((layer, i) => {
      dispatch({ type: 'layer/transform', id: layer.id, patch: cellToTransformPatch(cells[i]!) })
    })
    dispatch({ type: 'history/endBatch' })
  }

  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={{ gap: theme.spacing.sm, padding: theme.spacing.md }}
      style={{ flexGrow: 0, backgroundColor: theme.colors.background }}
    >
      {PRESETS.map((preset) => (
        <Pressable
          key={preset.id}
          onPress={() => apply(preset.id)}
          style={{
            paddingHorizontal: theme.spacing.md,
            paddingVertical: theme.spacing.sm,
            borderRadius: theme.radii.md,
            backgroundColor: theme.colors.surface,
          }}
        >
          <Text style={{ color: theme.colors.text, fontSize: theme.font.sizeSm, fontWeight: theme.font.weight }}>
            {preset.label}
          </Text>
        </Pressable>
      ))}
    </ScrollView>
  )
}
