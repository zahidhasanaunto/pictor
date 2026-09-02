import React, { type ReactNode } from 'react'
import { Pressable, StyleSheet, Text, type StyleProp, type ViewStyle } from 'react-native'
import { resolveTheme, type TimelineTheme } from './components'
import type { Rect } from './editorLayout'
import { IconPlus } from './icons'
import { EMPHASIS, TYPE } from './tokens'

/**
 * The `Add audio` / `Add text` rows beneath the clip track.
 *
 * Measured at 36 dp tall, starting at x 153 — indented to clear the track's
 * leading edge — with a `+` then a label. Two of them, at y 699 and 739.
 *
 * ## Disabled on purpose, and honestly
 *
 * Audio and text do not exist yet. The rows are present because their *space* is
 * part of the measured layout and an editor missing two rows does not look like
 * the reference — but a control that looks live and does nothing is worse than
 * one that is plainly off. So they render dimmed, refuse the press, and report
 * `disabled` to accessibility rather than merely looking grey: a screen reader
 * that announces "Add audio, button" for a control that cannot act is lying to
 * the person who most depends on it being true.
 *
 * `onPress` is optional. A row without one is disabled whether or not `disabled`
 * is passed, so a host cannot accidentally ship a live-looking row wired to
 * nothing.
 *
 * @experimental
 */

/** @experimental */
export interface VideoUtilityRowProps {
  rect: Rect
  label: string
  /** Omit to leave the row disabled — the state these ship in for now. */
  onPress?: () => void
  disabled?: boolean
  /** Explains *why* it is off, for screen readers. */
  disabledHint?: string
  icon?: ReactNode
  /** Measured indent from the left edge. */
  indent?: number
  theme?: TimelineTheme
  style?: StyleProp<ViewStyle>
}

/** Measured on the reference. @experimental */
export const UTILITY_ROW = { height: 36, indent: 153, iconSize: 18, gap: 10 }

/** @experimental */
export function VideoUtilityRow(props: VideoUtilityRowProps) {
  const theme = resolveTheme(props.theme)
  // A row with nothing to call is disabled, whatever the flag says.
  const disabled = props.disabled === true || props.onPress === undefined
  const indent = props.indent ?? UTILITY_ROW.indent

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      accessibilityState={{ disabled }}
      // Announced after the label, so the reason arrives with the control
      // rather than the user having to guess why nothing happened.
      accessibilityHint={disabled ? props.disabledHint : undefined}
      disabled={disabled}
      onPress={props.onPress}
      style={[
        styles.row,
        { paddingLeft: indent, opacity: disabled ? EMPHASIS.disabled : EMPHASIS.full },
        props.style,
      ]}
    >
      {props.icon ?? <IconPlus size={UTILITY_ROW.iconSize} color={theme.text} />}
      <Text style={[styles.label, { color: theme.text }]} numberOfLines={1}>
        {props.label}
      </Text>
    </Pressable>
  )
}

/** @experimental */
export interface VideoAddMediaButtonProps {
  onPress?: () => void
  disabled?: boolean
  /** Shown while a picker is open, so a second tap is not invited. */
  pending?: boolean
  size?: number
  theme?: TimelineTheme
  style?: StyleProp<ViewStyle>
  accessibilityLabel?: string
}

/** Measured: 48 dp circle, right of the track. @experimental */
export const ADD_MEDIA = { size: 48 }

/**
 * The circular `+` beside the clip track.
 *
 * Measured at 363,645 · 48 × 48 — to the right of the track rather than inside
 * it, so it does not scroll away with the content and is reachable at any
 * playhead position.
 *
 * It routes to whatever the host passes, which in the example is the same picker
 * boundary the tool rail's `Add clip` uses. One acquisition path, two entry
 * points: a second path would be a second place for a permission prompt or a
 * discarded promise to go wrong.
 *
 * @experimental
 */
export function VideoAddMediaButton(props: VideoAddMediaButtonProps) {
  const theme = resolveTheme(props.theme)
  const size = props.size ?? ADD_MEDIA.size
  const disabled = props.disabled === true || props.pending === true || props.onPress === undefined

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.accessibilityLabel ?? 'Add media'}
      accessibilityState={{ disabled, busy: props.pending === true }}
      disabled={disabled}
      onPress={props.onPress}
      style={[
        styles.add,
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundColor: theme.clip,
          borderColor: theme.clipBorder,
          opacity: disabled ? EMPHASIS.disabled : EMPHASIS.full,
        },
        props.style,
      ]}
    >
      <IconPlus size={size * 0.42} color={theme.text} />
    </Pressable>
  )
}

const styles = StyleSheet.create({
  row: {
    width: '100%',
    height: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: UTILITY_ROW.gap,
  },
  label: { ...TYPE.utility },
  add: { alignItems: 'center', justifyContent: 'center', borderWidth: 1 },
})
