import { deleteTargetFromProfile, useEditor } from '@pictor/core'
import { useCanvasMetrics } from '@pictor/skia'
import React from 'react'
import { StyleSheet, Text, View } from 'react-native'
import { useTheme } from '../theme'
import { useInteractionState } from './interactionState'

export interface InteractionGuidesProps {
  /** Label shown above the delete target. */
  deleteLabel?: string
}

/**
 * Alignment guides and the drag-to-delete target.
 *
 * DECISION: these are plain React Native views layered over `<EditorCanvas>`,
 * not Skia nodes inside `renderDocument`. Transient interaction chrome then
 * has no way of reaching an export — stronger than an `isExport` check — and
 * the single render path (invariant 1) stays untouched.
 *
 * Render as a child of `<EditorCanvas>`, which sizes its children to the
 * fitted document box, so percentage offsets here are document-relative.
 */
export function InteractionGuides({ deleteLabel = 'Drag to delete' }: InteractionGuidesProps) {
  const { profile } = useEditor()
  const metrics = useCanvasMetrics()
  const theme = useTheme()
  const { snap, layerDragActive, overDeleteTarget } = useInteractionState()
  const target = deleteTargetFromProfile(profile.interaction?.layers)

  if (!metrics) return null

  // radius is in document-WIDTH units, so it maps through the canvas width
  const radius = target ? target.radius * metrics.width : 0
  const size = radius * 2
  const active = overDeleteTarget

  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      {snap.centerX ? (
        <View
          style={{
            position: 'absolute',
            left: metrics.width / 2 - 1,
            top: 0,
            width: 2,
            height: metrics.height,
            backgroundColor: theme.colors.accent,
          }}
        />
      ) : null}
      {snap.centerY ? (
        <View
          style={{
            position: 'absolute',
            top: metrics.height / 2 - 1,
            left: 0,
            height: 2,
            width: metrics.width,
            backgroundColor: theme.colors.accent,
          }}
        />
      ) : null}

      {target && layerDragActive ? (
        <View
          style={{
            position: 'absolute',
            left: target.x * metrics.width - radius,
            top: target.y * metrics.height - radius,
            width: size,
            height: size,
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <View
            style={{
              width: size,
              height: size,
              borderRadius: radius,
              borderWidth: 2,
              borderColor: active ? theme.colors.danger : theme.colors.text,
              backgroundColor: active ? theme.colors.danger : 'transparent',
              opacity: active ? 1 : 0.85,
              alignItems: 'center',
              justifyContent: 'center',
              transform: [{ scale: active ? 1.15 : 1 }],
            }}
          >
            <Text
              style={{
                color: theme.colors.text,
                fontSize: radius * 0.7,
                fontWeight: theme.font.weight,
              }}
            >
              ×
            </Text>
          </View>
          <Text
            style={{
              position: 'absolute',
              top: -theme.spacing.lg,
              color: theme.colors.text,
              fontSize: theme.font.sizeSm,
              fontWeight: theme.font.weight,
            }}
            numberOfLines={1}
          >
            {deleteLabel}
          </Text>
        </View>
      ) : null}
    </View>
  )
}
