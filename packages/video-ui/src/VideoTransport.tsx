import {
  formatMicros,
  projectDuration,
  useVideoEditor,
  useVideoPlayhead,
  useVideoProject,
  useVideoSelection,
} from '@pictor-sdk/video-core'
import React, { type ReactNode } from 'react'
import { Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native'
import { resolveTheme, type TimelineTheme } from './components'

/**
 * Play/pause, rate, the editing verbs, and undo.
 *
 * Every action goes through the public store, so a host that replaces this row
 * entirely — which `renderControls` makes a one-liner — keeps transactional
 * undo without reimplementing any of it.
 *
 * Playback itself is **not** owned here. This package has no player and no
 * native dependency; the host wires `onPlay`/`onPause`/`onRate` to whichever
 * adapter it installed. That is what keeps the timeline usable with any
 * backend, and what keeps `@pictor-sdk/video-ui` free of Media3.
 *
 * @experimental
 */

/** What a host needs to implement to make the transport work. @experimental */
export interface VideoTransportActions {
  onPlay?: () => void
  onPause?: () => void
  onRate?: (rate: number) => void
}

/** @experimental */
export interface VideoTransportProps extends VideoTransportActions {
  playing?: boolean
  /** Rates offered. Defaults to the three a preview needs. */
  rates?: readonly number[]
  rate?: number
  theme?: TimelineTheme
  style?: StyleProp<ViewStyle>
  /** Replace the whole row, keeping every action. */
  renderControls?: (state: VideoTransportState) => ReactNode
}

/** Everything the default row draws, for a host replacing it. @experimental */
export interface VideoTransportState {
  playing: boolean
  rate: number
  rates: readonly number[]
  positionUs: number
  durationUs: number
  /** Formatted `m:ss.mmm`, from core, so hosts do not reinvent it. */
  positionLabel: string
  durationLabel: string
  canUndo: boolean
  canRedo: boolean
  hasSelection: boolean
  actions: {
    play: () => void
    pause: () => void
    setRate: (rate: number) => void
    split: () => void
    remove: () => void
    duplicate: () => void
    undo: () => void
    redo: () => void
  }
}

/** @experimental */
export function VideoTransport(props: VideoTransportProps) {
  const theme = resolveTheme(props.theme)
  const project = useVideoProject()
  const [playheadUs] = useVideoPlayhead()
  const [selection] = useVideoSelection()
  const editor = useVideoEditor()

  const rates = props.rates ?? [0.5, 1, 2]
  const durationUs = projectDuration(project)
  const selected = selection[0]

  const state: VideoTransportState = {
    playing: props.playing === true,
    rate: props.rate ?? 1,
    rates,
    positionUs: playheadUs,
    durationUs,
    positionLabel: formatMicros(playheadUs),
    durationLabel: formatMicros(durationUs),
    canUndo: editor.canUndo,
    canRedo: editor.canRedo,
    hasSelection: selection.length > 0,
    actions: {
      play: () => props.onPlay?.(),
      pause: () => props.onPause?.(),
      setRate: (rate: number) => props.onRate?.(rate),
      split: () => editor.splitAtPlayhead(),
      // Guarded rather than disabled-and-hoped: a host replacing the row gets
      // actions that are safe to call with nothing selected.
      remove: () => (selected ? editor.remove(selected) : undefined),
      duplicate: () => (selected ? editor.duplicate(selected) : undefined),
      undo: editor.undo,
      redo: editor.redo,
    },
  }

  if (props.renderControls) return <>{props.renderControls(state)}</>

  return (
    <View style={[styles.row, props.style]}>
      <Button
        label={state.playing ? 'pause' : 'play'}
        theme={theme}
        onPress={state.playing ? state.actions.pause : state.actions.play}
      />
      {rates.map((rate) => (
        <Button
          key={rate}
          label={`${rate}x`}
          theme={theme}
          active={state.rate === rate}
          onPress={() => state.actions.setRate(rate)}
        />
      ))}
      <Button label="split" theme={theme} onPress={state.actions.split} />
      <Button
        label="delete"
        theme={theme}
        disabled={!state.hasSelection}
        onPress={state.actions.remove}
      />
      <Button
        label="duplicate"
        theme={theme}
        disabled={!state.hasSelection}
        onPress={state.actions.duplicate}
      />
      <Button
        label="undo"
        theme={theme}
        disabled={!state.canUndo}
        onPress={state.actions.undo}
      />
      <Button
        label="redo"
        theme={theme}
        disabled={!state.canRedo}
        onPress={state.actions.redo}
      />
      <Text style={[styles.time, { color: theme.text }]}>
        {state.positionLabel} / {state.durationLabel}
      </Text>
    </View>
  )
}

function Button(props: {
  label: string
  theme: Required<TimelineTheme>
  onPress: () => void
  active?: boolean
  disabled?: boolean
}) {
  return (
    <Pressable
      onPress={props.onPress}
      disabled={props.disabled}
      style={[
        styles.button,
        {
          backgroundColor: props.active ? props.theme.clipSelected : props.theme.clip,
          opacity: props.disabled ? 0.4 : 1,
        },
      ]}
    >
      <Text style={[styles.buttonText, { color: props.theme.text }]}>{props.label}</Text>
    </Pressable>
  )
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 },
  button: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 6 },
  buttonText: { fontSize: 12 },
  time: { fontSize: 12, marginLeft: 'auto' },
})
