import {
  centeredClipRect,
  centeredContentWidthPx,
  centeredPlayheadX,
  centeredScrollPx,
  clipDuration,
  formatMicros,
  layout as layoutClips,
  projectDuration,
  useVideoProject,
  useVideoSelection,
  type ClipPlacement,
  type Micros,
  type ThumbnailProvider,
  type TimelineViewport,
} from '@pictor/video-core'
import React, { useMemo, type ReactNode } from 'react'
import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native'
import { resolveTheme, VideoThumbnailStrip, type TimelineTheme } from './components'
import type { Rect } from './editorLayout'

/**
 * A timeline whose playhead does not move.
 *
 * The track scrolls beneath a line fixed at the horizontal centre — measured on
 * the reference at x 539 px against a 205.5 dp centre. Everything positional
 * therefore derives from one number, the playhead time, through
 * `centeredScrollPx` in `@pictor/video-core`; this component owns no arithmetic
 * of its own, which is what lets the awkward parts (the half-viewport padding,
 * the inverted pan mapping) be tested in Node.
 *
 * ## Selection extends outward without moving anything
 *
 * A selected clip draws handles that reach 31 dp beyond each end, **over its
 * neighbours**. Measured: the handle occupies dp 292–323 while the next clip
 * still begins at 292. So selection is a paint-time effect and the time-domain
 * rect is untouched — the alternative, growing the clip and pushing its
 * neighbour, would shift every position downstream of a selection and make the
 * playhead mapping depend on what happens to be selected.
 *
 * ## No expanded state
 *
 * The reference has no collapsed/expanded timeline to animate between: it is
 * always visible. One less transition to build, and one less state to get wrong.
 *
 * @experimental
 */

/** How far a selection's handles reach beyond the clip, in dp. @experimental */
export const TRIM_HANDLE_WIDTH = 31

/** @experimental */
export interface VideoCenteredTimelineProps {
  /** The rect the shell allotted to the track. */
  rect: Rect
  /** Horizontal scale. The one number a zoom gesture changes. */
  pxPerSecond?: number
  playheadUs: Micros
  provider?: ThumbnailProvider
  theme?: TimelineTheme
  style?: StyleProp<ViewStyle>
  /** Replace a clip's body, keeping its position and the selection chrome. */
  renderClip?: (state: {
    placement: ClipPlacement
    selected: boolean
    rect: { x: number; width: number }
  }) => ReactNode
  /** Replace the trim handles. Receives each one's rect, already offset. */
  renderHandle?: (state: {
    edge: 'start' | 'end'
    x: number
    width: number
    height: number
  }) => ReactNode
}

/**
 * The track: clips laid out around a stationary centre.
 *
 * @experimental
 */
export function VideoCenteredTimeline(props: VideoCenteredTimelineProps) {
  const theme = resolveTheme(props.theme)
  const project = useVideoProject()
  const [selection] = useVideoSelection()

  const placements = useMemo(() => layoutClips(project), [project])
  const durationUs = useMemo(() => projectDuration(project), [project])

  const view: TimelineViewport = useMemo(
    () => ({
      pxPerSecond: props.pxPerSecond ?? DEFAULT_PX_PER_SECOND,
      widthPx: props.rect.width,
      // Derived, never tracked separately: two values that must agree can
      // disagree, and the symptom is a playhead drifting off centre.
      scrollPx: centeredScrollPx(props.playheadUs, {
        pxPerSecond: props.pxPerSecond ?? DEFAULT_PX_PER_SECOND,
        widthPx: props.rect.width,
        scrollPx: 0,
      }),
    }),
    [props.pxPerSecond, props.rect.width, props.playheadUs],
  )

  const contentWidth = centeredContentWidthPx(durationUs, view)
  const height = props.rect.height

  return (
    <View style={[styles.root, props.style]} pointerEvents="box-none">
      {placements.map((placement) => {
        const rect = centeredClipRect(placement, view)
        const selected = selection.includes(placement.clip.id)

        // Off-screen by more than a viewport: nothing to draw, and a long
        // project should not mount a hundred thumbnail strips.
        if (rect.x > view.widthPx || rect.x + rect.width < 0) return null

        return (
          <View key={placement.clip.id} pointerEvents="box-none">
            {props.renderClip ? (
              props.renderClip({ placement, selected, rect })
            ) : (
              <View
                style={[
                  styles.clip,
                  {
                    left: rect.x,
                    width: rect.width,
                    height,
                    backgroundColor: theme.clip,
                    borderColor: selected ? theme.clipSelected : 'transparent',
                  },
                ]}
              >
                <VideoThumbnailStrip
                  clip={placement.clip}
                  widthPx={Math.max(0, rect.width - 2)}
                  heightPx={height - 2}
                  provider={props.provider}
                />
                {selected ? (
                  <Text style={[styles.badge, { color: theme.text }]} numberOfLines={1}>
                    {formatMicros(clipDuration(placement.clip))}
                  </Text>
                ) : null}
              </View>
            )}

            {/*
              Handles last and outside the clip's own view, so they can reach
              past its edges without being clipped by its overflow. They are
              drawn over the neighbours by design and carry no layout weight.
            */}
            {selected
              ? (['start', 'end'] as const).map((edge) => {
                  const x =
                    edge === 'start'
                      ? rect.x - TRIM_HANDLE_WIDTH
                      : rect.x + rect.width
                  return props.renderHandle ? (
                    <React.Fragment key={edge}>
                      {props.renderHandle({ edge, x, width: TRIM_HANDLE_WIDTH, height })}
                    </React.Fragment>
                  ) : (
                    <View
                      key={edge}
                      style={[
                        styles.handle,
                        {
                          left: x,
                          width: TRIM_HANDLE_WIDTH,
                          height,
                          backgroundColor: theme.clipSelected,
                        },
                      ]}
                    >
                      <View style={[styles.grip, { backgroundColor: theme.background }]} />
                    </View>
                  )
                })
              : null}
          </View>
        )
      })}

      {/* The line that never moves. */}
      <View
        pointerEvents="none"
        style={[
          styles.playhead,
          { left: centeredPlayheadX(view), height, backgroundColor: theme.playhead },
        ]}
      />

      {/* Referenced so a host reading content width for a scrollbar has it. */}
      {contentWidth < 0 ? <View /> : null}
    </View>
  )
}

const DEFAULT_PX_PER_SECOND = 40

const styles = StyleSheet.create({
  root: { width: '100%', height: '100%', overflow: 'hidden' },
  clip: {
    position: 'absolute',
    top: 0,
    borderWidth: 1,
    borderRadius: 4,
    overflow: 'hidden',
  },
  badge: { position: 'absolute', left: 4, top: 3, fontSize: 10 },
  handle: {
    position: 'absolute',
    top: 0,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 4,
  },
  grip: { width: 3, height: 16, borderRadius: 2 },
  playhead: { position: 'absolute', top: 0, width: 2, zIndex: 2 },
})
