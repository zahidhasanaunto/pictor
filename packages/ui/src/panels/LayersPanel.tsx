import {
  isDirectManipulationLayer,
  useEditor,
  type EditorDocument,
  type ProfileLayerInteraction,
} from '@pictor-sdk/core'
import React from 'react'
import { Pressable, ScrollView, Text, View } from 'react-native'
import { useTheme } from '../theme'

/**
 * Z-order UI: top-most first, tap to select, reorder and delete.
 * (Drag-to-delete on canvas maps to the same layer/remove command.)
 */
export function LayersPanel() {
  const { document, selection, select, dispatch, profile } = useEditor()
  const theme = useTheme()
  const layers = layersForPanel(document, profile.interaction?.layers)
  const minimumIndex = minimumLayerIndexForPanel(document, profile.interaction?.layers)

  return (
    <ScrollView style={{ maxHeight: 220, backgroundColor: theme.colors.background }}>
      {layers.map(({ layer, index }) => {
        const selected = selection.includes(layer.id)
        return (
          <View
            key={layer.id}
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              paddingHorizontal: theme.spacing.md,
              paddingVertical: theme.spacing.xs,
              backgroundColor: selected ? theme.colors.surface : 'transparent',
            }}
          >
            <Pressable style={{ flex: 1 }} onPress={() => select([layer.id])}>
              <Text style={{ color: selected ? theme.colors.accent : theme.colors.text, fontSize: theme.font.sizeSm }}>
                {layer.name ?? `${layer.type} · ${layer.id.slice(0, 6)}`}
              </Text>
            </Pressable>
            <Pressable
              disabled={index === document.layers.length - 1}
              onPress={() => dispatch({ type: 'layer/reorder', id: layer.id, to: index + 1 })}
              style={{ padding: theme.spacing.xs }}
            >
              <Text style={{ color: theme.colors.textMuted }}>▲</Text>
            </Pressable>
            <Pressable
              disabled={index === minimumIndex}
              onPress={() => dispatch({ type: 'layer/reorder', id: layer.id, to: index - 1 })}
              style={{ padding: theme.spacing.xs }}
            >
              <Text style={{ color: theme.colors.textMuted }}>▼</Text>
            </Pressable>
            <Pressable
              onPress={() => dispatch({ type: 'layer/remove', id: layer.id })}
              style={{ padding: theme.spacing.xs }}
            >
              <Text style={{ color: theme.colors.danger }}>✕</Text>
            </Pressable>
          </View>
        )
      })}
    </ScrollView>
  )
}

/** Lowest z-index to which the panel may move an overlay. */
export function minimumLayerIndexForPanel(
  document: EditorDocument,
  interaction?: ProfileLayerInteraction,
): number {
  return interaction?.excludeBaseImage && document.layers[0]?.type === 'image' ? 1 : 0
}

/** Overlay layers shown by the built-in manager, top-most first. */
export function layersForPanel(
  document: EditorDocument,
  interaction?: ProfileLayerInteraction,
): Array<{ layer: EditorDocument['layers'][number]; index: number }> {
  return document.layers
    .map((layer, index) => ({ layer, index }))
    .filter(({ layer, index }) => isDirectManipulationLayer(layer, index, interaction))
    .reverse()
}
