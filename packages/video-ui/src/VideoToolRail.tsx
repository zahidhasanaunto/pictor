import React, { useCallback, useRef, type ReactNode } from 'react'
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type StyleProp,
  type ViewStyle,
} from 'react-native'
import { resolveTheme, type TimelineTheme } from './components'
import type { Rect } from './editorLayout'
import { EMPHASIS, TYPE } from './tokens'

/**
 * The tool rail, and the top bar above the picture.
 *
 * The rail's contents change with selection — global tools when nothing is
 * selected, clip actions when something is — but **its geometry does not**. Same
 * height, same item pitch, same scroll position. Measured on the reference: a
 * constant 70 dp pitch, six items, and the two sets occupy identical bounds.
 *
 * That is not a detail. A rail that resizes or jumps to the start when the
 * selection changes moves the control under the finger between the tap that
 * selects and the tap that acts, which is how a person deletes a clip they meant
 * to trim.
 *
 * Icons are drawn from Pictor's own glyph set — simple shapes composed from
 * views, so the package carries no image assets and nothing resembles any
 * third-party artwork.
 *
 * @experimental
 */

/** One entry in the rail. @experimental */
export interface VideoToolItem {
  /** Stable across a swap when the same action appears in both sets. */
  id: string
  label: string
  icon?: ReactNode
  disabled?: boolean
  /**
   * Currently in force, for the actions that are states rather than events.
   *
   * A preview rate is not a thing you do, it is a thing that is on; a rail that
   * cannot say which one is on leaves the user to infer it from the picture.
   */
  selected?: boolean
  onPress?: () => void
}

/** @experimental */
export interface VideoToolRailProps {
  rect: Rect
  items: readonly VideoToolItem[]
  /**
   * Distance between item centres. Measured at 70 dp.
   *
   * Fixed rather than derived from the item count, so a six-item rail and a
   * five-item rail put their shared items in the same place.
   */
  pitch?: number
  itemWidth?: number
  /**
   * Space kept clear at the bottom, for a system gesture handle drawn over the
   * rail. Defaults to the measured 24 dp.
   */
  bottomClearance?: number
  theme?: TimelineTheme
  style?: StyleProp<ViewStyle>
  /** Replace an item's rendering, keeping its position and hit area. */
  renderItem?: (item: VideoToolItem, index: number) => ReactNode
}

const DEFAULT_PITCH = 70
const DEFAULT_ITEM_WIDTH = 58

/**
 * Space kept clear at the bottom of the rail.
 *
 * The rail's *region* runs to the screen edge — that is what the reference
 * does, and its height is what places every row above it. But the reference's
 * rail *band* is 826–890 on a 914 dp screen, ending 24 dp short of the bottom,
 * and that gap is not decoration: Android draws its gesture handle there.
 *
 * Found by reverification rather than by design. Removing the example's bottom
 * inset put the whole control stack where the measurements say it belongs and,
 * in the same move, slid the rail's labels under the handle. The region and its
 * contents needed separating: the region reaches the edge, the contents stop
 * where the reference's band stops.
 */
const DEFAULT_BOTTOM_CLEARANCE = 24

/** @experimental */
export function VideoToolRail(props: VideoToolRailProps) {
  const theme = resolveTheme(props.theme)
  const pitch = props.pitch ?? DEFAULT_PITCH
  const itemWidth = props.itemWidth ?? DEFAULT_ITEM_WIDTH

  /**
   * Scroll position, preserved across a swap.
   *
   * A ref rather than state: restoring it must not re-render, and the value is
   * only ever read when the list identity changes.
   */
  const scrollX = useRef(0)
  const scroller = useRef<ScrollView | null>(null)

  const onScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    scrollX.current = event.nativeEvent.contentOffset.x
  }, [])

  const restore = useCallback(() => {
    // Re-applied after a content change, because a ScrollView whose children
    // are replaced resets to the start — which is exactly the jump this rail
    // must not make.
    if (scrollX.current > 0) {
      scroller.current?.scrollTo({ x: scrollX.current, animated: false })
    }
  }, [])

  return (
    <ScrollView
      ref={scroller}
      horizontal
      showsHorizontalScrollIndicator={false}
      onScroll={onScroll}
      onContentSizeChange={restore}
      scrollEventThrottle={16}
      contentContainerStyle={[
        styles.content,
        { paddingBottom: props.bottomClearance ?? DEFAULT_BOTTOM_CLEARANCE },
        props.style,
      ]}
      style={styles.scroller}
    >
      {props.items.map((item, index) => (
        <View key={item.id} style={{ width: pitch, alignItems: 'center' }}>
          {props.renderItem ? (
            props.renderItem(item, index)
          ) : (
            <Pressable
              accessibilityLabel={item.label}
              accessibilityRole="button"
              accessibilityState={{
                disabled: item.disabled === true,
                selected: item.selected === true,
              }}
              onPress={item.onPress}
              disabled={item.disabled}
              style={[
                styles.item,
                {
                  width: itemWidth,
                  opacity: item.disabled ? EMPHASIS.disabled : EMPHASIS.full,
                },
              ]}
            >
              <View
                style={[
                  styles.icon,
                  {
                    backgroundColor: theme.clip,
                    borderColor: item.selected ? theme.clipSelected : 'transparent',
                  },
                ]}
              >
                {item.icon}
              </View>
              <Text style={[styles.label, { color: theme.text }]} numberOfLines={1}>
                {item.label}
              </Text>
            </Pressable>
          )}
        </View>
      ))}
    </ScrollView>
  )
}

/** @experimental */
export interface VideoTopBarProps {
  rect: Rect
  theme?: TimelineTheme
  /** Leading action. Closes or goes back. */
  leading?: ReactNode
  /** Trailing action. Advances. */
  trailing?: ReactNode
  style?: StyleProp<ViewStyle>
}

/**
 * The bar over the picture.
 *
 * Two actions and no title, as measured: 44 × 44 targets at each end, and
 * nothing in the middle to compete with the video.
 *
 * @experimental
 */
export function VideoTopBar(props: VideoTopBarProps) {
  return (
    <View style={[styles.topBar, props.style]} pointerEvents="box-none">
      <View style={styles.topBarSlot}>{props.leading}</View>
      <View style={styles.topBarSlot}>{props.trailing}</View>
    </View>
  )
}

/** @experimental */
export interface VideoBarActionProps {
  label: string
  icon: ReactNode
  onPress?: () => void
  disabled?: boolean
  /** Why it is off. Announced to screen readers. */
  disabledHint?: string
  theme?: TimelineTheme
}

/**
 * One 44 dp action in the top bar.
 *
 * Exists so `Next` can be **off rather than absent** when the host has no export
 * yet. A control that is missing teaches the user it does not exist; a control
 * that is present and dimmed teaches them it is not ready, which is the true
 * statement. What it must never be is present, live, and silently doing
 * nothing — a Next that appears to work and produces no file is a worse lie
 * than either.
 *
 * A host that passes no `onPress` gets the disabled rendering automatically, so
 * an unwired action cannot look ready by omission.
 *
 * @experimental
 */
export function VideoBarAction(props: VideoBarActionProps) {
  const theme = resolveTheme(props.theme)
  const disabled = props.disabled === true || props.onPress === undefined
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      accessibilityState={{ disabled }}
      accessibilityHint={disabled ? props.disabledHint : undefined}
      disabled={disabled}
      onPress={props.onPress}
      hitSlop={8}
      style={[styles.barAction, { opacity: disabled ? EMPHASIS.disabled : EMPHASIS.full }]}
    >
      <View style={{ opacity: 1 }}>{props.icon}</View>
      <Text style={[styles.barActionLabel, { color: theme.text }]} numberOfLines={1}>
        {props.label}
      </Text>
    </Pressable>
  )
}

const styles = StyleSheet.create({
  scroller: { width: '100%', height: '100%' },
  content: { alignItems: 'center', paddingHorizontal: 8 },
  item: { alignItems: 'center', justifyContent: 'center', gap: 6 },
  icon: {
    width: 44,
    height: 44,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    // Inset, so a selected item is the same 44 dp as an unselected one and the
    // rail's pitch does not shift when the selection moves.
    borderWidth: 1.5,
  },
  label: { ...TYPE.label },
  topBar: {
    width: '100%',
    height: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
  },
  topBarSlot: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  barAction: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', gap: 2 },
  barActionLabel: { ...TYPE.barAction },
})
