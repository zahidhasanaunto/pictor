import { useVideoSelection, useVideoStore } from '@pictor-sdk/video-core'
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Gesture, GestureDetector } from 'react-native-gesture-handler'
import { runOnJS } from 'react-native-reanimated'
import {
  Pressable,
  StyleSheet,
  Text,
  View,
  type LayoutChangeEvent,
  type StyleProp,
  type ViewStyle,
} from 'react-native'
import { resolveTheme, type TimelineTheme } from './components'
import type { Rect } from './editorLayout'
import {
  SPEED_DETENTS,
  formatSpeed,
  fractionAtSpeed,
  speedAtFraction,
} from './speedCurve'
import { createSpeedSession } from './speedSession'

/**
 * Speed, as a band rather than a sheet.
 *
 * The reference does not present a bottom sheet for a tool. There is no scrim,
 * no drag handle, no corner radius and no title — the tool **replaces the rail
 * band in place** and nothing else on screen moves. So this occupies the same
 * rect the rail did, and the shell needs no new region for it.
 *
 * Measured: Cancel at 0,826 (51 × 64), slider at 51,842 (272 × 32), value at
 * 323,851, Done at 360,826. Cancel and Done are glyphs, an × and a tick, not
 * words.
 *
 * ## Nothing snaps
 *
 * Detents are drawn at 1×, 2× and 5× and are **not magnetic**: on the device,
 * dragging past one lands on 1.9×, not 2.0×. They are a legend. The default
 * preset therefore has no snapping, no rounding of the stored value, and no
 * haptics — haptics were never measured, and inventing feedback the reference
 * does not give would be guessing at feel rather than matching it. A host that
 * wants any of that can ask for it through {@link VideoSpeedBandProps}.
 *
 * ## Back does not close it
 *
 * On the device, system back with the band open raised the editor-exit
 * confirmation, and a second back returned to the still-open band with its
 * pending value intact. So this component ignores back entirely; only Cancel and
 * Done end a session, and a host's back handler should leave it alone.
 *
 * @experimental
 */

/** @experimental */
export interface VideoSpeedBandProps {
  rect: Rect
  /** Leave the band. Called after the session has been committed or rolled back. */
  onClose: () => void
  theme?: TimelineTheme
  style?: StyleProp<ViewStyle>
  /**
   * Pull the value to a detent within this fraction of the track.
   *
   * **Off by default, because the reference does not snap.** A host that wants
   * magnetic detents can set a small fraction here; the Instagram-style preset
   * leaves it undefined.
   */
  snapWithinFraction?: number
  /** Called at each detent crossing, for a host that wants haptics. Unmeasured. */
  onDetentCrossed?: (speed: number) => void
  /** Replace the value label. */
  renderValue?: (speed: number) => React.ReactNode
}

/** @experimental */
export function VideoSpeedBand(props: VideoSpeedBandProps) {
  const theme = resolveTheme(props.theme)
  const store = useVideoStore()
  const [selection] = useVideoSelection()
  const clipId = selection[0]

  const session = useMemo(() => createSpeedSession(store), [store])
  const [speed, setSpeed] = useState(1)
  const [trackWidth, setTrackWidth] = useState(0)
  const lastDetent = useRef<number | null>(null)

  useEffect(() => {
    if (!clipId) return
    session.begin(clipId)
    setSpeed(session.originalSpeed)
    // An unmount mid-session rolls back, for the same reason a reorder does:
    // a half-chosen speed is not an edit anyone asked for.
    return () => session.cancel()
  }, [clipId, session])

  const apply = useCallback(
    (fraction: number) => {
      let next = speedAtFraction(fraction)

      // Optional, and off in the preset. Rounding the stored value would be
      // snapping under another name, so it is only ever done deliberately.
      const threshold = props.snapWithinFraction
      if (threshold !== undefined) {
        for (const detent of SPEED_DETENTS) {
          if (Math.abs(fraction - fractionAtSpeed(detent)) <= threshold) {
            next = detent
            break
          }
        }
      }

      if (props.onDetentCrossed) {
        const crossed = SPEED_DETENTS.find(
          (d) =>
            (speed < d && next >= d) || (speed > d && next <= d),
        )
        if (crossed !== undefined && lastDetent.current !== crossed) {
          lastDetent.current = crossed
          props.onDetentCrossed(crossed)
        }
      }

      setSpeed(next)
      session.preview(next)
    },
    [props, session, speed],
  )

  const onTouch = useCallback(
    (x: number) => {
      if (trackWidth <= 0) return
      apply(Math.max(0, Math.min(1, x / trackWidth)))
    },
    [apply, trackWidth],
  )

  /**
   * The slider, as a recognised gesture rather than a responder.
   *
   * A responder on this view competed with the timeline's arena through the
   * legacy responder system, which has no way to express "this touch is mine
   * and will stay mine". Gesture Handler does, and the two now arbitrate in the
   * same arena instead of racing two different ones.
   *
   * `minDistance(0)` because a tap on the track is a legitimate way to set a
   * value — the slider is a position, not a drag.
   */
  const slider = useMemo(
    () =>
      Gesture.Pan()
        .minDistance(0)
        .onBegin((event) => {
          'worklet'
          runOnJS(onTouch)(event.x)
        })
        .onUpdate((event) => {
          'worklet'
          runOnJS(onTouch)(event.x)
        }),
    [onTouch],
  )

  const thumbFraction = fractionAtSpeed(speed)

  return (
    <View style={[styles.band, props.style]}>
      <Pressable
        accessibilityLabel="Cancel"
        onPress={() => {
          session.cancel()
          props.onClose()
        }}
        style={styles.action}
      >
        <View style={[styles.crossA, { backgroundColor: theme.text }]} />
        <View style={[styles.crossB, { backgroundColor: theme.text }]} />
      </Pressable>

      <GestureDetector gesture={slider}>
      <View
        style={styles.track}
        collapsable={false}
        onLayout={(event: LayoutChangeEvent) => setTrackWidth(event.nativeEvent.layout.width)}
      >
        <View style={[styles.rail, { backgroundColor: theme.clipBorder }]} />
        <View
          style={[
            styles.rail,
            styles.railFilled,
            { width: `${thumbFraction * 100}%`, backgroundColor: theme.text },
          ]}
        />
        {/* Drawn, not magnetic. */}
        {SPEED_DETENTS.map((detent) => (
          <View
            key={detent}
            style={[
              styles.detent,
              { left: `${fractionAtSpeed(detent) * 100}%`, backgroundColor: theme.text },
            ]}
          />
        ))}
        <View
          style={[
            styles.thumb,
            { left: `${thumbFraction * 100}%`, backgroundColor: theme.text },
          ]}
        />
      </View>
      </GestureDetector>

      {props.renderValue ? (
        props.renderValue(speed)
      ) : (
        <Text style={[styles.value, { color: theme.text }]}>{formatSpeed(speed)}</Text>
      )}

      <Pressable
        accessibilityLabel="Done"
        onPress={() => {
          session.commit()
          props.onClose()
        }}
        style={styles.action}
      >
        <View style={[styles.tickShort, { backgroundColor: theme.text }]} />
        <View style={[styles.tickLong, { backgroundColor: theme.text }]} />
      </Pressable>
    </View>
  )
}

const styles = StyleSheet.create({
  band: {
    width: '100%',
    height: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    gap: 12,
  },
  action: { width: 51, height: 64, alignItems: 'center', justifyContent: 'center' },
  track: { flex: 1, height: 32, justifyContent: 'center' },
  rail: { position: 'absolute', left: 0, right: 0, height: 3, borderRadius: 2 },
  railFilled: { right: undefined },
  detent: { position: 'absolute', width: 4, height: 4, borderRadius: 2, opacity: 0.6 },
  thumb: { position: 'absolute', width: 22, height: 22, borderRadius: 11, marginLeft: -11 },
  value: { fontSize: 13, minWidth: 44, textAlign: 'right' },
  // Glyphs composed from views: no image assets, nothing resembling third-party
  // artwork.
  crossA: { position: 'absolute', width: 20, height: 2, transform: [{ rotate: '45deg' }] },
  crossB: { position: 'absolute', width: 20, height: 2, transform: [{ rotate: '-45deg' }] },
  tickShort: {
    position: 'absolute',
    width: 9,
    height: 2,
    transform: [{ translateX: -5 }, { translateY: 3 }, { rotate: '45deg' }],
  },
  tickLong: {
    position: 'absolute',
    width: 17,
    height: 2,
    transform: [{ translateX: 3 }, { rotate: '-45deg' }],
  },
})
