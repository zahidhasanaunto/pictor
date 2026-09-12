/**
 * Headless video demo: a whole timeline built, edited, scrubbed and serialized
 * with `@pictor-sdk/video-core` alone — no Skia, no `@pictor-sdk/ui`, no player.
 *
 * That is the point of the screen. Video M1 delivers the timeline model before
 * anything can draw it, so the only honest demonstration is one that shows the
 * numbers: where each clip lands, what is on screen at the playhead, and what
 * the project serializes to. Nothing here decodes or renders a frame, and the
 * clips carry synthetic sources for that reason.
 */
import {
  activeAt,
  clipAt,
  createAudioItem,
  createVideoClip,
  createVideoHistory,
  createVideoOverlay,
  createVideoProject,
  durationPolicyOf,
  formatMicros,
  layout,
  MICROS_PER_SECOND,
  projectDuration,
  secondsToMicros,
  sequenceDuration,
  serializeVideo,
  type Micros,
  type VideoCommand,
  type VideoHistory,
  type VideoProject,
} from '@pictor-sdk/video-core'
import React, { useMemo, useReducer, useRef, useState } from 'react'
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'

/**
 * Two sequential clips, one timed text overlay, one audio item.
 *
 * The sources are synthetic descriptors: `MediaSource` is opaque to the
 * timeline, which never opens it — only serializable, so a draft round-trips.
 * A real host would pass a URI here and hand the same value to a decoder
 * adapter, keeping any native handle in its own table keyed by it.
 */
function buildProject(): VideoProject {
  const first = createVideoClip(
    'video',
    { kind: 'synthetic', label: 'clip A' },
    { duration: secondsToMicros(6), size: { width: 1080, height: 1920 } },
  )
  const second = createVideoClip(
    'video',
    { kind: 'synthetic', label: 'clip B' },
    { duration: secondsToMicros(4), size: { width: 1080, height: 1920 } },
  )
  const caption = createVideoOverlay(
    'text',
    secondsToMicros(2),
    secondsToMicros(3),
    { text: 'timed caption', size: 0.08 },
  )
  const music = createAudioItem(
    'music',
    { kind: 'synthetic', label: 'bed' },
    { duration: secondsToMicros(12) },
    { gain: 0.6 },
  )
  return createVideoProject({
    clips: [first, second],
    overlays: [caption],
    audio: [music],
  })
}

const SCRUB_STEP: Micros = MICROS_PER_SECOND

export function HeadlessVideo() {
  // The history owns the project; React only needs to be told it changed. A
  // useState holding the project would make every command two sources of truth.
  const history = useRef<VideoHistory | null>(null)
  if (!history.current) history.current = createVideoHistory(buildProject())
  const editor = history.current
  const [, bump] = useReducer((n: number) => n + 1, 0)
  const [time, setTime] = useState<Micros>(0)

  const project = editor.present
  const total = projectDuration(project)
  const placements = useMemo(() => layout(project), [project])
  const playhead = clipAt(project, time)
  const active = activeAt(project, time)

  function run(command: VideoCommand) {
    if (editor.apply(command)) bump()
  }

  function scrub(delta: Micros) {
    setTime((t) => Math.min(total, Math.max(0, t + delta)))
  }

  const first = project.clips[0]
  const serialized = serializeVideo(project)

  return (
    <ScrollView style={styles.root} contentContainerStyle={styles.content}>
      <Text style={styles.h1}>Headless video timeline</Text>
      <Text style={styles.note}>
        @pictor-sdk/video-core only — no renderer, no player, no native module.
      </Text>

      <Text style={styles.h2}>Layout</Text>
      {placements.map((p, index) => (
        <View key={p.clip.id} style={styles.row}>
          <Text style={styles.rowLabel}>
            {index + 1}. {p.clip.kind}
          </Text>
          <Text style={styles.rowValue}>
            {formatMicros(p.start)} → {formatMicros(p.end)}
          </Text>
        </View>
      ))}
      <View style={styles.row}>
        <Text style={styles.rowLabel}>sequence</Text>
        <Text style={styles.rowValue}>{formatMicros(sequenceDuration(project))}</Text>
      </View>
      <View style={styles.row}>
        <Text style={styles.rowLabel}>duration ({durationPolicyOf(project)})</Text>
        <Text style={styles.rowValue}>{formatMicros(total)}</Text>
      </View>
      <Text style={styles.note}>
        The music runs 12s over a 10s cut. Under the default Reels policy the
        project still ends with the picture.
      </Text>

      <Text style={styles.h2}>Playhead {formatMicros(time)}</Text>
      <View style={styles.buttons}>
        <Button label="−1s" onPress={() => scrub(-SCRUB_STEP)} />
        <Button label="+1s" onPress={() => scrub(SCRUB_STEP)} />
        <Button label="end" onPress={() => setTime(total)} />
      </View>
      <View style={styles.row}>
        <Text style={styles.rowLabel}>clip</Text>
        <Text style={styles.rowValue}>
          {playhead
            ? `${playhead.placement.clip.kind} @ source ${formatMicros(playhead.sourceTime)}`
            : 'none'}
        </Text>
      </View>
      <View style={styles.row}>
        <Text style={styles.rowLabel}>overlays</Text>
        <Text style={styles.rowValue}>{active.overlays.length}</Text>
      </View>
      <View style={styles.row}>
        <Text style={styles.rowLabel}>audible</Text>
        <Text style={styles.rowValue}>{active.audio.length}</Text>
      </View>

      <Text style={styles.h2}>Commands</Text>
      <View style={styles.buttons}>
        <Button
          label="trim A to 3s"
          onPress={() => {
            if (!first) return
            run({ type: 'clip/trim', id: first.id, sourceIn: 0, sourceOut: secondsToMicros(3) })
          }}
        />
        <Button
          label="A after B"
          onPress={() => {
            if (!first) return
            run({ type: 'clip/reorder', id: first.id, to: 1 })
          }}
        />
      </View>
      <View style={styles.buttons}>
        <Button
          label="undo"
          disabled={!editor.canUndo}
          onPress={() => run({ type: 'history/undo' })}
        />
        <Button
          label="redo"
          disabled={!editor.canRedo}
          onPress={() => run({ type: 'history/redo' })}
        />
      </View>

      <Text style={styles.h2}>Serialized</Text>
      <Text style={styles.json}>
        schema v{project.schemaVersion} · {project.clips.length} clips ·{' '}
        {project.overlays.length} overlays · {project.audio.length} audio · {serialized.length}{' '}
        bytes
      </Text>
    </ScrollView>
  )
}

function Button({
  label,
  onPress,
  disabled,
}: {
  label: string
  onPress: () => void
  disabled?: boolean
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      style={[styles.button, disabled && styles.buttonOff]}
    >
      <Text style={styles.buttonText}>{label}</Text>
    </Pressable>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000' },
  content: { padding: 18, paddingTop: 90, paddingBottom: 60 },
  h1: { color: '#fff', fontSize: 22, fontWeight: '700' },
  h2: { color: '#fff', fontSize: 15, fontWeight: '600', marginTop: 22, marginBottom: 6 },
  note: { color: '#888', fontSize: 12, marginTop: 4 },
  row: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 4 },
  rowLabel: { color: '#aaa', fontSize: 13 },
  rowValue: { color: '#fff', fontSize: 13, fontVariant: ['tabular-nums'] },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 6 },
  button: { backgroundColor: '#1e1e1e', borderRadius: 8, paddingVertical: 8, paddingHorizontal: 12 },
  buttonOff: { opacity: 0.35 },
  buttonText: { color: '#fff', fontSize: 13 },
  json: { color: '#7c7', fontSize: 12, marginTop: 4 },
})
