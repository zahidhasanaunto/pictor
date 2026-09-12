import { useEditor } from '@pictor-sdk/core'
import React from 'react'
import { ActivityIndicator, Pressable, Text, View } from 'react-native'
import { useTheme } from '../theme'

/** What the top bar slot receives: the transaction actions and undo state. */
export interface TopBarProps {
  onCancel?: () => void
  onNext?: () => void
  /** true while an export is running (Next shows a spinner). */
  busy?: boolean
}

/** The default top bar: cancel, undo/redo, and the action that ends the session. */
export function TopBar({ onCancel, onNext, busy = false }: TopBarProps) {
  const { canUndo, canRedo, dispatch } = useEditor()
  const theme = useTheme()
  const button = (label: string, enabled: boolean, onPress?: () => void, color?: string) => (
    <Pressable disabled={!enabled} onPress={onPress} style={{ padding: theme.spacing.sm }}>
      <Text
        style={{
          color: enabled ? (color ?? theme.colors.text) : theme.colors.textMuted,
          fontSize: theme.font.size,
          fontWeight: theme.font.weight,
        }}
      >
        {label}
      </Text>
    </Pressable>
  )
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        paddingHorizontal: theme.spacing.sm,
        backgroundColor: theme.colors.background,
      }}
    >
      {button('Cancel', !!onCancel, onCancel)}
      <View style={{ flexDirection: 'row' }}>
        {button('↺', canUndo, () => dispatch({ type: 'history/undo' }))}
        {button('↻', canRedo, () => dispatch({ type: 'history/redo' }))}
      </View>
      {busy ? (
        <ActivityIndicator color={theme.colors.accent} style={{ padding: theme.spacing.sm }} />
      ) : (
        button('Next', !!onNext, onNext, theme.colors.accent)
      )}
    </View>
  )
}
