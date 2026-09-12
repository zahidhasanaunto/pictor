import { deleteTargetFromProfile, useEditor } from '@pictor-sdk/core'
import { useCanvasMetrics } from '@pictor-sdk/skia'
import React from 'react'
import { StyleSheet, Text, View } from 'react-native'
import { useTheme } from '../theme'
import { useInteractionState } from './interactionState'

/** The centre and rotation guides shown while a layer snaps. */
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

      {snap.rotation ? (
        <View
          style={{
            position: 'absolute',
            top: theme.spacing.md,
            alignSelf: 'center',
            backgroundColor: 'rgba(0,0,0,0.6)',
            borderRadius: theme.radii.lg,
            paddingHorizontal: theme.spacing.md,
            paddingVertical: theme.spacing.xs,
          }}
        >
          <Text
            style={{
              color: theme.colors.text,
              fontSize: theme.font.sizeSm,
              fontWeight: theme.font.weight,
            }}
          >
            Right-angle snap
          </Text>
        </View>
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
              borderColor: theme.colors.text,
              // a scrim keeps the target legible over light photos, which a
              // plain white ring is not
              backgroundColor: active ? theme.colors.danger : 'rgba(0,0,0,0.45)',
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
        </View>
      ) : null}

      {/* the label sits in the full-canvas box, not the target-sized one, so a
          longer or translated string is never clipped by the target diameter */}
      {target && layerDragActive ? (
        <View
          style={{
            position: 'absolute',
            left: 0,
            right: 0,
            top: target.y * metrics.height - radius - theme.spacing.lg * 2,
            alignItems: 'center',
          }}
        >
          <Text
            style={{
              color: theme.colors.text,
              fontSize: theme.font.sizeSm,
              fontWeight: theme.font.weight,
              backgroundColor: 'rgba(0,0,0,0.45)',
              paddingHorizontal: theme.spacing.sm,
              paddingVertical: theme.spacing.xs,
              borderRadius: theme.radii.sm,
              overflow: 'hidden',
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
