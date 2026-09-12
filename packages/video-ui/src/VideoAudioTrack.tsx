import React, { useMemo } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { Gesture, GestureDetector } from 'react-native-gesture-handler'
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  type SharedValue,
} from 'react-native-reanimated'
/*
  Imported for the JS runtime only.

  None of these may be called from a worklet: a `'worklet'` function from
  another package is not linked at the call site, and the call throws
  `TypeError: Object is not a function` on the UI thread — which Reanimated
  turns into a fatal `CppException`, not a caught error. Measured on the text
  track: dragging a bar killed the process.
*/
import {
  assignAudioLanes,
  audioGainToPercent,
  formatMicros,
  overlayLaneCount,
  type AudioItem,
  type VideoCommand,
  type VideoProject,
} from '@pictor-sdk/video-core'
import {
  audioDragTo,
  audioSpanCommand,
  audioSpanOf,
  type AudioBarAction,
  type AudioDragKind,
} from './audioTrackSession'
import { textTrackIntentAt } from './textTrackSession'
/*
  The text track's geometry, reused rather than copied.

  `textBarRects` and `textTrackIntentAt` decide where a bar sits and which one a
  finger landed on, and neither asks what the bar contains — they are named for
  the track that needed them first, not for a restriction. A second copy is how
  two tracks start disagreeing about where a boundary is, which is the defect
  the shared lane rule already exists to prevent. `overlayId` therefore carries
  an audio item's id here.
*/
import { textBarRects, type TextBarRect } from './textTrackGeometry'
import { trackTranslateX } from './useTimelineGestures'
import { TYPE } from './tokens'
import type { TimelineTheme } from './components'

/**
 * The music track: one bar per sound, on the timeline's own scale.
 *
 * Built to the same shape as `VideoTextTrack`, and for the same measured
 * reasons — one parent transform however many bars, one detector deciding once
 * at touch-down, lanes computed from the spans rather than taken from paint
 * order. Each of those was a defect on the text track before it was a rule
 * here; see that file for what each one cost.
 *
 * ## What differs, and why
 *
 * A sound owns a **window into a source**, so its length is
 * `sourceOut - sourceIn` and trimming the start edge has to move `start` and
 * `sourceIn` together. That makes a settled gesture one of three different
 * commands rather than always the same one — see `audioTrackSession.ts`.
 *
 * ## Nothing here decides what a sound is like
 *
 * Volume and fades are shown and adjusted, never interpreted.
 * `compileAudioMixProgram` is the only definition of what a gain or a ramp
 * *does*, and this file does not contain a second one.
 *
 * @experimental
 */

/**
 * A live retime, in **pixels**.
 *
 * Deliberately not a span. Turning a drag into a window means applying the
 * timing rules, and those live in `@pictor-sdk/video-core` — a package whose
 * worklets this one cannot call. So the UI runtime carries the finger's
 * displacement and the span is derived once, on the JS runtime, at release.
 *
 * @experimental
 */
export interface AudioTrackDraft {
  audioId: string
  kind: AudioDragKind
  deltaPx: number
}

/*
  The adjustment actions a bar offers are declared beside the code that turns
  them into commands, in `audioTrackSession.ts`. Two lists would drift, and the
  one that drifts is always the one a person is pressing.
*/
export type { AudioBarAction }

/** The step a timing action takes. @experimental */
export const AUDIO_NUDGE_US = 100_000

/** The step a volume action takes, in percent. @experimental */
export const AUDIO_VOLUME_STEP = 5

/** The step a fade action takes. @experimental */
export const AUDIO_FADE_STEP_US = 250_000

const ACTION_LABELS: Record<AudioBarAction, string> = {
  'move-earlier': 'Move earlier',
  'move-later': 'Move later',
  'start-earlier': 'Start earlier',
  'start-later': 'Start later',
  'end-earlier': 'End earlier',
  'end-later': 'End later',
  'volume-up': 'Volume up',
  'volume-down': 'Volume down',
  'fade-in-longer': 'Longer fade in',
  'fade-in-shorter': 'Shorter fade in',
  'fade-out-longer': 'Longer fade out',
  'fade-out-shorter': 'Shorter fade out',
  duplicate: 'Duplicate',
  delete: 'Delete',
}

const ACTIONS = Object.keys(ACTION_LABELS) as readonly AudioBarAction[]

/** @experimental */
export interface VideoAudioTrackProps {
  project: VideoProject
  theme: TimelineTheme
  pxPerSecond: number
  /** The live playhead, for the parent transform. */
  playheadUs?: SharedValue<number>
  selectedId: string | null
  /** A live retime, drawn on the dragged bar only. */
  draft?: SharedValue<AudioTrackDraft | null>
  /** The row the track is given. Lanes divide it. */
  height: number
  /**
   * The track's on-screen width, for the centred timeline's leading pad.
   *
   * The clip track places content at `widthPx / 2 + usToPx(start)`, because the
   * playhead sits at the centre of the viewport and timeline zero is half a
   * screen in. A track that used `usToPx(start)` alone would draw every bar
   * half a viewport left of the audio it represents — correct against itself,
   * wrong against everything else.
   */
  viewportWidth: number
  onSelect(audioId: string): void
  /** One command on release, only when the retime changed something. */
  onCommand?(command: VideoCommand): void
  /** Deterministic adjustment, so dragging is not the only path. */
  onAdjust?(audioId: string, action: AudioBarAction): void
  /** What a bar is called. Defaults to the kind of sound it is. */
  labelOf?(item: AudioItem): string
}

/** @experimental */
export function VideoAudioTrack(props: VideoAudioTrackProps) {
  const { project, pxPerSecond, theme } = props

  const lanes = useMemo(() => assignAudioLanes(project.audio), [project.audio])
  const bars = useMemo(() => textBarRects(lanes, pxPerSecond), [lanes, pxPerSecond])
  const laneCount = overlayLaneCount(lanes)
  /*
    Lanes divide the row rather than extending it.

    The reserved row is what the shell measured. A track that grew past it
    overlapped the tool rail on the text track — and, once, was pushed off the
    screen entirely while staying in the accessibility tree, which reads exactly
    like a rendering bug and is not one.
  */
  const laneHeight = props.height / Math.max(1, laneCount)
  const leadingPad = props.viewportWidth / 2

  /*
    The slider's own width: the whole timeline, plus the pad at each end.

    Not `absoluteFill`. A slider sized to the viewport lays bars out beyond its
    own width, and the track clips to its bounds — so bars are culled the moment
    scrolling would have brought them into view, silently.
  */
  const contentWidth = useMemo(() => {
    let end = 0
    for (const l of lanes) if (l.endUs > end) end = l.endUs
    return leadingPad * 2 + (end * pxPerSecond) / 1_000_000
  }, [lanes, leadingPad, pxPerSecond])

  const itemById = useMemo(() => {
    const map = new Map<string, AudioItem>()
    for (const a of project.audio) map.set(a.id, a)
    return map
  }, [project.audio])

  const intent = useSharedValue<{ kind: 'none' } | { kind: AudioDragKind; audioId: string }>({
    kind: 'none',
  })
  const draft = props.draft
  const playheadUs = props.playheadUs
  const selectedId = props.selectedId
  const onCommand = props.onCommand

  /**
   * Turn the finger's displacement into one command, on the JS runtime.
   *
   * Every timing rule is applied here and nowhere else, so an adjustment action
   * and a drag cannot disagree about where a boundary is.
   */
  const settle = (audioId: string, kind: AudioDragKind, deltaPx: number) => {
    const item = itemById.get(audioId)
    if (!item || !(pxPerSecond > 0)) return
    const anchor = audioSpanOf(item)
    const deltaUs = Math.round((deltaPx / pxPerSecond) * 1_000_000)
    const next = audioDragTo(anchor, kind, deltaUs, item.metadata.duration ?? anchor.sourceOut)
    // Cancellation, a reversal to the anchor and a clamp already in force all
    // come back null, and dispatch nothing.
    const command = audioSpanCommand(audioId, anchor, next)
    if (command !== null) onCommand?.(command)
  }

  const retime = Gesture.Pan()
    .onBegin((event) => {
      'worklet'
      // Content space: the track is slid by the parent and padded by half the
      // viewport, so both come off before asking which bar this is.
      const scroll = playheadUs ? trackTranslateX(playheadUs.value as never, pxPerSecond) : 0
      const decided = textTrackIntentAt(
        bars,
        event.x + scroll - leadingPad,
        event.y,
        laneHeight,
        { selectedId },
      )
      if (decided.kind === 'none') {
        intent.value = { kind: 'none' }
        return
      }
      const kind: AudioDragKind =
        decided.kind === 'move' ? 'move' : decided.edge === 'start' ? 'trim-start' : 'trim-end'
      intent.value = { kind, audioId: decided.overlayId }
      if (draft) draft.value = { audioId: decided.overlayId, kind, deltaPx: 0 }
    })
    .onUpdate((event) => {
      'worklet'
      const current = intent.value
      if (current.kind === 'none' || !draft) return
      draft.value = {
        audioId: current.audioId,
        kind: current.kind,
        deltaPx: event.translationX,
      }
    })
    .onEnd((event) => {
      'worklet'
      const current = intent.value
      intent.value = { kind: 'none' }
      if (draft) draft.value = null
      if (current.kind === 'none') return
      runOnJS(settle)(current.audioId, current.kind, event.translationX)
    })
    .onFinalize((_event, success) => {
      'worklet'
      // Cancelled or interrupted: drop the draft and say nothing.
      if (!success) {
        intent.value = { kind: 'none' }
        if (draft) draft.value = null
      }
    })

  return (
    <GestureDetector gesture={retime}>
      <View
        style={[styles.track, { height: props.height }]}
        accessibilityLabel="Music track"
        collapsable={false}
      >
        <TrackSlider
          playheadUs={props.playheadUs}
          pxPerSecond={pxPerSecond}
          contentWidth={contentWidth}
        >
          {bars.map((bar) => {
            const item = itemById.get(bar.overlayId)
            if (!item) return null
            return (
              <AudioBar
                key={bar.overlayId}
                bar={bar}
                leadingPad={leadingPad}
                item={item}
                theme={theme}
                laneHeight={laneHeight}
                selected={bar.overlayId === props.selectedId}
                draft={props.draft}
                label={props.labelOf ? props.labelOf(item) : defaultLabel(item)}
                onSelect={props.onSelect}
                onAdjust={props.onAdjust}
              />
            )
          })}
        </TrackSlider>
      </View>
    </GestureDetector>
  )
}

/** What to call a sound when the host has no better name. */
function defaultLabel(item: AudioItem): string {
  return item.kind === 'music' ? 'Music' : item.kind === 'voice' ? 'Voice-over' : 'Sound'
}

/**
 * The one animated transform the whole track rides on.
 *
 * `trackTranslateX`, the same call the clip track, the ruler and the text track
 * make — two copies of one expression is how a bar ends up a pixel away from
 * the clip boundary it is supposed to line up with.
 */
function TrackSlider(props: {
  playheadUs?: SharedValue<number>
  pxPerSecond: number
  contentWidth: number
  children: React.ReactNode
}) {
  const { playheadUs, pxPerSecond } = props
  const style = useAnimatedStyle(() => {
    if (!playheadUs) return { transform: [{ translateX: 0 }] }
    return { transform: [{ translateX: -trackTranslateX(playheadUs.value as never, pxPerSecond) }] }
  }, [pxPerSecond])

  const box = {
    position: 'absolute' as const,
    left: 0,
    top: 0,
    bottom: 0,
    width: props.contentWidth,
  }

  if (!playheadUs) {
    return (
      <View style={box} pointerEvents="box-none">
        {props.children}
      </View>
    )
  }
  return (
    <Animated.View style={[box, style]} pointerEvents="box-none">
      {props.children}
    </Animated.View>
  )
}

/**
 * One bar.
 *
 * Static unless it is the one being dragged. `useAnimatedStyle` is called
 * unconditionally — hooks cannot be conditional — but its body returns the
 * identity transform for every bar that is not the draft's subject, so a
 * non-dragged bar costs one comparison per frame and no layout.
 */
function AudioBar(props: {
  bar: TextBarRect
  leadingPad: number
  item: AudioItem
  theme: TimelineTheme
  laneHeight: number
  selected: boolean
  draft?: SharedValue<AudioTrackDraft | null>
  label: string
  onSelect(id: string): void
  onAdjust?(id: string, action: AudioBarAction): void
}) {
  const { bar, item, theme, draft } = props
  const id = bar.overlayId

  const style = useAnimatedStyle(() => {
    const live = draft ? draft.value : null
    if (!live || live.audioId !== id) {
      return { transform: [{ translateX: 0 }], width: bar.width }
    }
    /*
      Presentation only, straight from the finger.

      The document's answer is computed on the JS runtime at release. No timing
      rule is applied here: duplicating the clamps to make the preview exact
      would be two implementations of one rule, and the one on this thread
      cannot call the real one. A bar may therefore overshoot a boundary until
      release, when it settles to the clamped window.
    */
    const d = live.deltaPx
    if (live.kind === 'move') return { transform: [{ translateX: d }], width: bar.width }
    if (live.kind === 'trim-start') {
      // The start edge moves and the end stays: shift and shrink together, or
      // the far edge visibly drifts.
      return { transform: [{ translateX: d }], width: Math.max(1, bar.width - d) }
    }
    return { transform: [{ translateX: 0 }], width: Math.max(1, bar.width + d) }
  }, [id, bar.width])

  const startLabel = formatMicros(item.start as never)
  const lengthLabel = formatMicros(Math.max(0, item.sourceOut - item.sourceIn) as never)
  const volume = audioGainToPercent(item.gain)
  const fadeIn = item.fadeIn ?? 0
  const fadeOut = item.fadeOut ?? 0
  /*
    Everything a person needs without seeing the bar.

    Volume and fades are read out because they are otherwise invisible: a sound
    at 20% looks exactly like one at 100%, and a fade is not something a bar can
    show at any useful size.
  */
  const fadeLabel =
    fadeIn > 0 || fadeOut > 0
      ? `, fade in ${formatMicros(fadeIn as never)}, fade out ${formatMicros(fadeOut as never)}`
      : ''

  return (
    <Animated.View
      style={[
        styles.bar,
        {
          left: props.leadingPad + bar.x,
          top: bar.lane * props.laneHeight,
          height: props.laneHeight - 2,
          backgroundColor: props.selected ? theme.clipSelected : theme.clip,
          borderColor: theme.clipBorder,
        },
        style,
      ]}
    >
      <Pressable
        style={StyleSheet.absoluteFill}
        accessibilityRole="button"
        accessibilityLabel={
          `${props.label}, starts ${startLabel}, lasts ${lengthLabel}, volume ${volume}%${fadeLabel}`
        }
        accessibilityState={{ selected: props.selected }}
        accessibilityActions={ACTIONS.map((a) => ({ name: a, label: ACTION_LABELS[a] }))}
        onAccessibilityAction={(event) => {
          props.onAdjust?.(id, event.nativeEvent.actionName as AudioBarAction)
        }}
        onPress={() => props.onSelect(id)}
        testID={`audio-bar-${id}`}
      >
        <Text
          numberOfLines={1}
          style={[styles.label, { color: props.selected ? theme.background : theme.text }]}
        >
          {props.label}
          {volume === 100 ? '' : ` · ${volume}%`}
        </Text>
      </Pressable>
    </Animated.View>
  )
}

const styles = StyleSheet.create({
  track: { width: '100%', overflow: 'hidden' },
  bar: {
    position: 'absolute',
    borderRadius: 4,
    borderWidth: StyleSheet.hairlineWidth,
    justifyContent: 'center',
    overflow: 'hidden',
  },
  label: { ...TYPE.label, paddingHorizontal: 6 },
})
