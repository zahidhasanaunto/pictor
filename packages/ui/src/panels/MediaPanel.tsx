import {
  initialMediaTransform,
  mediaConfigFromProfile,
  useEditor,
  type ImageLayerData,
} from '@pictor-sdk/core'
import { preferResolvedSize, useResolvedImageSize } from '@pictor-sdk/skia'
import React from 'react'
import { Pressable, Text, View } from 'react-native'
import { useBaseMediaLayer } from '../gestures/StoryMediaGestureSurface'
import { useTheme } from '../theme'

/**
 * The base-photo tool panel.
 *
 * It is deliberately thin: the gestures live on the canvas surface, and the
 * Cancel/Done transaction comes from `ToolPanelHost`, which opens a history
 * batch for any tool with a panel. The panel only offers the affordances that
 * are not gestures — a reset to the initial fit — and explains the interaction.
 */
export function MediaPanel() {
  const { document, dispatch, profile } = useEditor()
  const layer = useBaseMediaLayer()
  const theme = useTheme()
  // same size the renderer and the gesture surface use, so Reset agrees with them
  const data = layer?.data as ImageLayerData | undefined
  const resolved = useResolvedImageSize(data?.source)

  if (!layer) {
    return (
      <View style={{ padding: theme.spacing.lg }}>
        <Text style={{ color: theme.colors.textMuted, fontSize: theme.font.sizeSm }}>
          This document has no base photo.
        </Text>
      </View>
    )
  }

  const reset = () => {
    const config = mediaConfigFromProfile(profile.interaction?.media)
    dispatch({
      type: 'layer/transform',
      id: layer.id,
      patch: initialMediaTransform(
        preferResolvedSize(resolved, data?.intrinsic),
        document.size,
        config,
      ),
    })
  }

  return (
    <View style={{ padding: theme.spacing.lg, gap: theme.spacing.md }}>
      <Text style={{ color: theme.colors.textMuted, fontSize: theme.font.sizeSm }}>
        Drag to reposition · pinch to zoom · twist to rotate · double-tap to zoom
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Reset photo placement"
        onPress={reset}
        style={{
          alignSelf: 'flex-start',
          paddingHorizontal: theme.spacing.md,
          paddingVertical: theme.spacing.sm,
          borderRadius: theme.radii.md,
          backgroundColor: theme.colors.surface,
        }}
      >
        <Text style={{ color: theme.colors.text, fontSize: theme.font.size }}>Reset</Text>
      </Pressable>
    </View>
  )
}
