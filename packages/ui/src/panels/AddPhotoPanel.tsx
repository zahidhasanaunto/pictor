import { useEditor } from '@pictor-sdk/core'
import React, { useEffect, useMemo, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { useHostCallbacks } from '../hostCallbacks'
import { useTheme } from '../theme'
import { createAddPhotoController } from './addPhotoController'

/**
 * The add-photo control: one press, one picker, one undo entry.
 *
 * Nothing happens on mount. Opening a picker because a panel appeared would
 * take the choice away from the user and make a stray tool tap launch the
 * gallery, so acquisition waits for an explicit press.
 *
 * All the asynchronous behaviour lives in `createAddPhotoController`, which is
 * testable without mounting anything. This is the shell.
 *
 * @experimental
 */
export function AddPhotoPanel() {
  const { dispatch, select } = useEditor()
  const host = useHostCallbacks()
  const theme = useTheme()
  const [pending, setPending] = useState(false)

  const controller = useMemo(
    () =>
      createAddPhotoController({
        // Read through the ref at call time, so a host re-creating its closure
        // does not rebuild the controller mid-request.
        requestImages: host.current.requestImages
          ? () => host.current.requestImages!()
          : undefined,
        dispatch,
        select,
        onError: (error) => host.current.onError?.(error),
      }),
    [dispatch, select, host],
  )

  // Disposal is what makes a late result harmless: the picker can resolve long
  // after the user has closed the tool.
  useEffect(() => () => controller.dispose(), [controller])

  // Session-scoped, like the panel's image target: whether a picker exists is
  // decided at mount. A host that wires `requestImages` while this is open sees
  // it on the next open.
  const available = controller.isAvailable()

  const press = async () => {
    if (!available || pending) return
    setPending(true)
    try {
      await controller.request()
    } finally {
      setPending(false)
    }
  }

  return (
    <View style={{ backgroundColor: theme.colors.background, padding: theme.spacing.lg }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Add photos"
        accessibilityState={{ disabled: !available || pending }}
        disabled={!available || pending}
        onPress={press}
        style={{
          paddingVertical: theme.spacing.md,
          borderRadius: theme.radii.sm,
          borderWidth: 1,
          borderColor: available ? theme.colors.accent : theme.colors.track,
          alignItems: 'center',
          opacity: available && !pending ? 1 : 0.45,
        }}
      >
        <Text
          style={{
            color: available ? theme.colors.accent : theme.colors.textMuted,
            fontSize: theme.font.size,
            fontWeight: theme.font.weight,
          }}
        >
          {pending ? 'Choosing…' : 'Add photos'}
        </Text>
      </Pressable>
      <Text
        style={{
          color: theme.colors.textMuted,
          fontSize: theme.font.sizeSm,
          textAlign: 'center',
          marginTop: theme.spacing.sm,
        }}
      >
        {available
          ? 'Pick one or more photos to place on the story'
          : `Unavailable — pass \`requestImages\` to <Editor>`}
      </Text>
    </View>
  )
}
