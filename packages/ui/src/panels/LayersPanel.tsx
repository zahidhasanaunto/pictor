import { useEditor } from '@pictor/core'
import React from 'react'
import { Pressable, ScrollView, Text, View } from 'react-native'
import { useTheme } from '../theme'

/**
 * Z-order UI: top-most first, tap to select, reorder and delete.
 * (Drag-to-delete on canvas maps to the same layer/remove command.)
 */
export function LayersPanel() {
  const { document, selection, select, dispatch } = useEditor()
  const theme = useTheme()
  const layers = [...document.layers].reverse()

  return (
    <ScrollView style={{ maxHeight: 220, backgroundColor: theme.colors.background }}>
      {layers.map((layer, revIndex) => {
        const index = document.layers.length - 1 - revIndex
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
              disabled={index === 0}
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
