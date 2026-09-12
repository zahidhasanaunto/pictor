import type { Micros } from '@pictor-sdk/video-core'
import React, { useMemo } from 'react'
import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native'
import Animated, { useAnimatedStyle, type SharedValue } from 'react-native-reanimated'
import { resolveTheme, type TimelineTheme } from './components'
import type { Rect } from './editorLayout'
import { rulerTicks, windowAnchorUs, type RulerTick } from './rulerTicks'
import { trackTranslateX } from './useTimelineGestures'
import { EMPHASIS, TYPE } from './tokens'

/**
 * The timebar: marks that scroll under a playhead that does not.
 *
 * Measured full-bleed and 32 dp tall, sitting directly above the clip track and
 * scrolling with it. That "with it" is the whole design constraint — the ruler
 * and the track must agree to the pixel, or a tick sits beside a clip boundary
 * that is meant to be the same instant.
 *
 * So there is **one** scroll calculation. The marks are laid out once in content
 * space by {@link rulerTicks}, and this component applies exactly
 * {@link trackTranslateX} — the same function `VideoCenteredTimeline` uses. It
 * does not recompute a scroll from the playhead; it reuses the one that already
 * exists.
 *
 * The transform runs on the UI thread from the playhead's shared value, so
 * scrolling the ruler costs no React render. The marks themselves only change
 * when the duration or the scale does.
 *
 * @experimental
 */

/** @experimental */
export interface VideoTimeRulerProps {
  rect: Rect
  durationUs: Micros
  pxPerSecond: number
  /**
   * The playhead, on the UI thread.
   *
   * Omit it and the ruler renders unscrolled at the current `playheadUs` — the
   * static fallback a host without Reanimated gets, rather than nothing.
   */
  playheadValue?: SharedValue<number>
  playheadUs?: Micros
  theme?: TimelineTheme
  style?: StyleProp<ViewStyle>
  /** Replace a mark, keeping its position. */
  renderTick?: (tick: RulerTick) => React.ReactNode
}

/** Measured on the reference. @experimental */
export const RULER = { height: 32, majorTick: 10, minorTick: 5, labelSize: 10 }

/** @experimental */
export function VideoTimeRuler(props: VideoTimeRulerProps) {
  const theme = resolveTheme(props.theme)
  const { rect, durationUs, pxPerSecond } = props

  /**
   * Only the marks near the playhead.
   *
   * Quantised first, so the array is referentially stable until the playhead
   * has travelled a third of a viewport — a couple of new arrays per drag
   * rather than one per sample.
   */
  const anchorUs = windowAnchorUs(props.playheadUs ?? 0, rect.width, pxPerSecond)
  const ticks = useMemo(
    () => rulerTicks({ durationUs, pxPerSecond, widthPx: rect.width, aroundUs: anchorUs }),
    [durationUs, pxPerSecond, rect.width, anchorUs],
  )

  return (
    <View style={[styles.root, props.style]} pointerEvents="none">
      <ScrolledMarks
        playheadValue={props.playheadValue}
        playheadUs={props.playheadUs ?? 0}
        pxPerSecond={pxPerSecond}
      >
        {ticks.map((tick) =>
          props.renderTick ? (
            <React.Fragment key={tick.timeUs}>{props.renderTick(tick)}</React.Fragment>
          ) : (
            <View key={tick.timeUs} style={[styles.tickSlot, { left: tick.x }]}>
              <View
                style={[
                  styles.tick,
                  {
                    height: tick.major ? RULER.majorTick : RULER.minorTick,
                    backgroundColor: theme.text,
                    // Minor marks recede: an evenly bright ruler is a fence, and
                    // the eye cannot find the labelled marks in it.
                    opacity: tick.major ? EMPHASIS.secondary : EMPHASIS.faint,
                  },
                ]}
              />
              {tick.label === undefined ? null : (
                <Text style={[styles.label, { color: theme.text }]} numberOfLines={1}>
                  {tick.label}
                </Text>
              )}
            </View>
          ),
        )}
      </ScrolledMarks>
    </View>
  )
}

/**
 * The one transform, shared with the track.
 *
 * Split out so the animated style has a single responsibility and so the static
 * fallback — a host that passes no shared value — is visibly the same geometry
 * with the scroll frozen rather than a second code path.
 */
function ScrolledMarks(props: {
  playheadValue?: SharedValue<number>
  playheadUs: Micros
  pxPerSecond: number
  children: React.ReactNode
}) {
  const { playheadValue, pxPerSecond } = props
  const style = useAnimatedStyle(() => {
    if (!playheadValue) return { transform: [{ translateX: 0 }] }
    return { transform: [{ translateX: -trackTranslateX(playheadValue.value, pxPerSecond) }] }
  }, [pxPerSecond])

  if (!playheadValue) {
    return (
      <View
        style={[
          StyleSheet.absoluteFill,
          { transform: [{ translateX: -trackTranslateX(props.playheadUs, pxPerSecond) }] },
        ]}
      >
        {props.children}
      </View>
    )
  }
  /*
   * No `renderToHardwareTextureAndroid` here, and the reason is measured.
   *
   * It was the obvious fix for the cost below and it **blanked the ruler
   * entirely**. A hardware layer is rasterised at the view's own bounds, and
   * these marks are absolutely positioned in content space — most of them lie
   * far outside those bounds until the transform brings them in. They were
   * therefore clipped out of the texture, and translating an empty texture
   * produces an empty ruler.
   *
   * The cost is real and is addressed where it comes from: by generating a
   * window of marks rather than all of them. See `rulerTicks`.
   */
  return <Animated.View style={[StyleSheet.absoluteFill, style]}>{props.children}</Animated.View>
}

const styles = StyleSheet.create({
  root: { width: '100%', height: '100%', overflow: 'hidden', justifyContent: 'flex-start' },
  tickSlot: { position: 'absolute', top: 0, alignItems: 'center' },
  // Centred on its own time: a mark drawn from the left edge would sit half a
  // stroke later than the instant it marks.
  tick: { width: 1, marginLeft: -0.5 },
  label: { ...TYPE.tick, marginTop: 3, opacity: EMPHASIS.secondary },
})
