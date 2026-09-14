import { useEditor, type ImageLayerData } from '@pictor-sdk/core'
import React from 'react'
import { Pressable, ScrollView, Text } from 'react-native'
import { useTheme } from '../theme'
import { fitImageToLayoutCell, layoutCellBounds, type LayoutPreset } from './layoutMath'

const PRESETS: Array<{ id: LayoutPreset; label: string }> = [
  { id: '1', label: 'Single' },
  { id: '2v', label: '2 rows' },
  { id: '2h', label: '2 cols' },
  { id: '3v', label: '3 rows' },
  { id: '4grid', label: 'Grid' },
  { id: '6grid', label: '6 grid' },
]

/** Layout grids: snap the image layers into the chosen arrangement. */
export function LayoutPanel() {
  const { document, dispatch } = useEditor()
  const theme = useTheme()

  const apply = (preset: LayoutPreset) => {
    const cells = layoutCellBounds(preset)
    const images = document.layers.filter((l) => l.type === 'image')
    // Calculate before opening history: invalid intrinsic data cannot leave a batch open.
    const fits = images.slice(0, cells.length).map((layer, i) => ({
      layer, fit: fitImageToLayoutCell(cells[i]!, document.size, (layer.data as ImageLayerData).intrinsic),
    }))
    dispatch({ type: 'history/beginBatch', label: 'layout' })
    fits.forEach(({ layer, fit }) => {
      dispatch({ type: 'layer/transform', id: layer.id, patch: fit.transform })
      dispatch({ type: 'layer/patchData', id: layer.id, patch: { crop: fit.crop, pixelSnap: fit.pixelSnap } })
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
