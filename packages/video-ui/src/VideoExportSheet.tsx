import React from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import type { ExportSessionState } from './exportSession'
import type { TimelineTheme } from './components'

/**
 * What an export looks like while it happens, and after.
 *
 * Deliberately small. It shows one line of status, a bar, and the one or two
 * actions that make sense for the phase it is in — nothing else, because this
 * slice owns no sharing, no gallery, no preview player and no file
 * destinations, and a button for any of them would be a promise the adapter
 * cannot keep.
 *
 * ## The uri is not on screen
 *
 * A cache path is not a product. It tells a user nothing they can act on, it is
 * a private path, and putting it in the UI makes it something a screenshot in a
 * bug report leaks. The completion state says the export finished; what to *do*
 * with it is the next slice's question.
 *
 * ## Every action is labelled and every disabled state is real
 *
 * A progress dialog whose buttons stay live is how an export gets cancelled
 * twice or retried into a second job. `disabled` here follows the session's own
 * `busy`, so the control and the state machine cannot disagree.
 *
 * @experimental
 */

/** @experimental */
export interface VideoExportSheetProps {
  state: ExportSessionState
  theme: TimelineTheme
  onCancel(): void
  onRetry(): void
  onDone(): void
}

/** The one line a person reads to know what is happening. */
function statusOf(state: ExportSessionState): string {
  switch (state.phase) {
    case 'preparing':
      return 'Preparing export…'
    case 'exporting':
      return `Exporting… ${state.percent}%`
    case 'cancelling':
      // Held until settlement, not swapped for "cancelled" on the press: the
      // encode is still unwinding and its resources are still allocated.
      return 'Cancelling…'
    case 'completed':
      return 'Export complete'
    case 'cancelled':
      return 'Export cancelled'
    case 'failed':
      return state.failure?.message ?? 'Export failed'
    default:
      return ''
  }
}

/** @experimental */
export function VideoExportSheet({
  state,
  theme,
  onCancel,
  onRetry,
  onDone,
}: VideoExportSheetProps): React.ReactElement | null {
  if (state.phase === 'idle') return null

  const running = state.phase === 'preparing' || state.phase === 'exporting'
  const settling = state.phase === 'cancelling'
  const finished = state.phase === 'completed'
  const recoverable = state.phase === 'failed' || state.phase === 'cancelled'
  const status = statusOf(state)

  return (
    <View
      style={[styles.sheet, { backgroundColor: theme.background, borderColor: theme.clipBorder }]}
      accessibilityRole="alert"
      accessibilityLabel={status}
      accessibilityLiveRegion="polite"
    >
      <Text style={[styles.status, { color: theme.text }]} accessibilityRole="text">
        {status}
      </Text>

      {(running || settling) && (
        <View
          style={[styles.track, { backgroundColor: theme.clip }]}
          accessibilityRole="progressbar"
          accessibilityLabel="Export progress"
          // The percentage, not the phase: a bar that reads its own label is
          // the only part of this a screen reader can follow continuously.
          accessibilityValue={{ min: 0, max: 100, now: state.percent }}
        >
          <View
            style={[
              styles.fill,
              { backgroundColor: theme.handle, width: `${Math.max(2, state.percent)}%` },
            ]}
          />
        </View>
      )}

      <View style={styles.actions}>
        {(running || settling) && (
          <Action
            label="Cancel"
            theme={theme}
            // Disabled once the request is in: pressing again cannot make it
            // stop sooner, and a live button suggests otherwise.
            disabled={settling}
            hint={settling ? 'Finishing cancellation' : 'Stop the export'}
            onPress={onCancel}
          />
        )}
        {recoverable && (
          <Action label="Retry" theme={theme} hint="Start the export again" onPress={onRetry} />
        )}
        {(finished || recoverable) && (
          <Action label="Done" theme={theme} hint="Dismiss" primary onPress={onDone} />
        )}
      </View>
    </View>
  )
}

function Action({
  label,
  theme,
  onPress,
  hint,
  disabled = false,
  primary = false,
}: {
  label: string
  theme: TimelineTheme
  onPress(): void
  hint: string
  disabled?: boolean
  primary?: boolean
}): React.ReactElement {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      // Announced, not merely painted: a dimmed button a screen reader reports
      // as available is worse than no button.
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={[
        styles.action,
        { borderColor: theme.clipBorder },
        primary && { backgroundColor: theme.handle },
        disabled && styles.disabled,
      ]}
    >
      <Text style={[styles.actionLabel, { color: primary ? theme.background : theme.text }]}>
        {label}
      </Text>
    </Pressable>
  )
}

const styles = StyleSheet.create({
  sheet: { borderRadius: 14, borderWidth: 1, gap: 12, padding: 16 },
  status: { fontSize: 15, fontWeight: '600' },
  track: { borderRadius: 3, height: 6, overflow: 'hidden' },
  fill: { height: '100%' },
  actions: { flexDirection: 'row', gap: 10, justifyContent: 'flex-end' },
  action: { borderRadius: 10, borderWidth: 1, paddingHorizontal: 18, paddingVertical: 10 },
  actionLabel: { fontSize: 14, fontWeight: '600' },
  disabled: { opacity: 0.4 },
})
