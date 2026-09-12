import {
  clipRect,
  playheadX,
  trimHandleRects,
  usToPx,
  type ClipPlacement,
  type Micros,
  type ThumbnailProvider,
  type TimelineViewport,
  type VideoClip,
} from '@pictor-sdk/video-core'
import React, { type ReactNode } from 'react'
import { PLAYHEAD_Z } from './trimVisual'
import { Image, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native'
import { useThumbnails } from './useThumbnails'

/**
 * The timeline's visual primitives.
 *
 * Every one takes a `style` and a render prop, and none of them is required.
 * A host can replace any single piece — its own clip body, its own playhead —
 * without giving up the geometry, the gestures or the transactions, which is
 * the difference between a customizable editor and a themeable one.
 *
 * **No branding, no palette assumptions.** The defaults are neutral greys, and
 * every colour is a prop. Nothing here is named after or drawn to resemble any
 * third-party product.
 *
 * These are React Native views over pure arithmetic. Video composition lives in
 * `@pictor-sdk/video-skia`; this package has no Skia dependency at all.
 *
 * @experimental
 */

/** Colours every component reads. All optional, all overridable. @experimental */
export interface TimelineTheme {
  background?: string
  clip?: string
  clipSelected?: string
  clipBorder?: string
  playhead?: string
  handle?: string
  text?: string
}

const DEFAULT_THEME: Required<TimelineTheme> = {
  background: '#101010',
  clip: '#2a2a2a',
  clipSelected: '#3d5a80',
  clipBorder: '#4a4a4a',
  playhead: '#f0f0f0',
  handle: '#f0f0f0',
  text: '#c8c8c8',
}

/** @experimental */
export function resolveTheme(theme?: TimelineTheme): Required<TimelineTheme> {
  return { ...DEFAULT_THEME, ...theme }
}

// ─────────────────────────────────────────────────────────────
// VideoThumbnailStrip
// ─────────────────────────────────────────────────────────────

/** @experimental */
export interface VideoThumbnailStripProps {
  clip: VideoClip
  /** How wide the strip is on screen, in pixels. */
  widthPx: number
  heightPx: number
  provider?: ThumbnailProvider
  /** Source-time span the user can see, so it decodes that first. */
  visible?: { fromUs: Micros; toUs: Micros }
  style?: StyleProp<ViewStyle>
  /** Replace the whole strip. Receives what has been decoded so far. */
  renderStrip?: (state: { times: Micros[]; images: Record<number, unknown> }) => ReactNode
}

/**
 * A clip's frames, laid left to right across its width.
 *
 * The spacing follows the strip's own width rather than a fixed count: a clip
 * trimmed to half a second should show two frames, not the same twelve squeezed
 * together, and a long one should not decode a frame per pixel.
 *
 * @experimental
 */
export function VideoThumbnailStrip(props: VideoThumbnailStripProps) {
  const { clip, widthPx, heightPx } = props
  // One thumbnail per (roughly) square tile. Squares because the strip's height
  // is the only size we know for certain, and a tile per height keeps the
  // decode count proportional to screen area rather than to clip length.
  const tiles = Math.max(1, Math.round(widthPx / Math.max(1, heightPx)))
  const everyUs = Math.max(1, Math.round((clip.sourceOut - clip.sourceIn) / tiles))

  const { times, images } = useThumbnails({
    provider: props.provider,
    source: clip.source,
    startUs: clip.sourceIn,
    endUs: clip.sourceOut,
    everyUs,
    widthPx: Math.max(1, Math.round(heightPx)),
    visible: props.visible,
  })

  if (props.renderStrip) return <>{props.renderStrip({ times, images })}</>

  return (
    <View style={[styles.strip, { width: widthPx, height: heightPx }, props.style]}>
      {times.map((time) => {
        const image = images[time]
        return (
          <View key={time} style={{ width: widthPx / times.length, height: heightPx }}>
            {typeof image === 'string' ? (
              <Image source={{ uri: image }} style={styles.fill} resizeMode="cover" />
            ) : null}
          </View>
        )
      })}
    </View>
  )
}

// ─────────────────────────────────────────────────────────────
// VideoTrimHandles
// ─────────────────────────────────────────────────────────────

/** @experimental */
export interface VideoTrimHandlesProps {
  placement: ClipPlacement
  view: TimelineViewport
  handleWidthPx?: number
  theme?: TimelineTheme
  /** Replace both handles. Receives their computed spans. */
  renderHandle?: (state: { edge: 'left' | 'right'; x: number; width: number }) => ReactNode
}

/**
 * The two grab targets at a clip's ends.
 *
 * Positioned relative to the clip, so a host that moves the clip does not have
 * to move these; and never overlapping, which is what `trimHandleRects`
 * guarantees for clips too narrow to hold two.
 *
 * @experimental
 */
export function VideoTrimHandles(props: VideoTrimHandlesProps) {
  const theme = resolveTheme(props.theme)
  const width = props.handleWidthPx ?? 14
  const { left, right } = trimHandleRects(props.placement, props.view, width)
  const rect = clipRect(props.placement, props.view)

  const spans = [
    { edge: 'left' as const, x: left.x - rect.x, width: left.width },
    { edge: 'right' as const, x: right.x - rect.x, width: right.width },
  ]

  return (
    <>
      {spans.map((span) =>
        props.renderHandle ? (
          <React.Fragment key={span.edge}>{props.renderHandle(span)}</React.Fragment>
        ) : (
          <View
            key={span.edge}
            pointerEvents="none"
            style={[
              styles.handle,
              { left: span.x, width: span.width, backgroundColor: theme.handle },
            ]}
          />
        ),
      )}
    </>
  )
}

// ─────────────────────────────────────────────────────────────
// VideoClipItem
// ─────────────────────────────────────────────────────────────

/** @experimental */
export interface VideoClipItemProps {
  placement: ClipPlacement
  view: TimelineViewport
  selected?: boolean
  heightPx?: number
  provider?: ThumbnailProvider
  theme?: TimelineTheme
  style?: StyleProp<ViewStyle>
  /** Replace the clip's body entirely. */
  renderClip?: (state: {
    placement: ClipPlacement
    selected: boolean
    x: number
    width: number
  }) => ReactNode
  children?: ReactNode
}

/** One clip: its frames, its selection state, and whatever a host adds. @experimental */
export function VideoClipItem(props: VideoClipItemProps) {
  const theme = resolveTheme(props.theme)
  const height = props.heightPx ?? 56
  const rect = clipRect(props.placement, props.view)
  const selected = props.selected === true

  if (props.renderClip) {
    return <>{props.renderClip({ placement: props.placement, selected, ...rect })}</>
  }

  return (
    <View
      style={[
        styles.clip,
        {
          left: rect.x,
          width: rect.width,
          height,
          backgroundColor: selected ? theme.clipSelected : theme.clip,
          borderColor: selected ? theme.playhead : theme.clipBorder,
        },
        props.style,
      ]}
    >
      <VideoThumbnailStrip
        clip={props.placement.clip}
        widthPx={Math.max(0, rect.width - 2)}
        heightPx={height - 2}
        provider={props.provider}
      />
      {selected ? (
        <VideoTrimHandles placement={props.placement} view={props.view} theme={props.theme} />
      ) : null}
      {props.children}
    </View>
  )
}

// ─────────────────────────────────────────────────────────────
// VideoPlayhead
// ─────────────────────────────────────────────────────────────

/** @experimental */
export interface VideoPlayheadProps {
  /** Viewport x. Usually driven from a shared value, not React state. */
  x: number
  heightPx?: number
  theme?: TimelineTheme
  style?: StyleProp<ViewStyle>
  render?: (state: { x: number }) => ReactNode
}

/**
 * The playhead line.
 *
 * Takes an x rather than a time on purpose: during playback the position is a
 * shared value updated on the UI thread, and a component that took a time would
 * have to be re-rendered by React sixty times a second to show it.
 *
 * @experimental
 */
export function VideoPlayhead(props: VideoPlayheadProps) {
  const theme = resolveTheme(props.theme)
  if (props.render) return <>{props.render({ x: props.x })}</>
  return (
    <View
      pointerEvents="none"
      style={[
        styles.playhead,
        { left: props.x, height: props.heightPx ?? 56, backgroundColor: theme.playhead },
        props.style,
      ]}
    />
  )
}

/** Convert a time to the playhead's x, for hosts driving it from React. @experimental */
export function playheadPosition(timeUs: Micros, view: TimelineViewport): number {
  return playheadX(timeUs, view)
}

// ─────────────────────────────────────────────────────────────
// VideoTrack
// ─────────────────────────────────────────────────────────────

/** @experimental */
export interface VideoTrackProps {
  placements: readonly ClipPlacement[]
  view: TimelineViewport
  selection?: readonly string[]
  heightPx?: number
  provider?: ThumbnailProvider
  theme?: TimelineTheme
  style?: StyleProp<ViewStyle>
  /** Replace how each clip is drawn, keeping the track's layout. */
  renderClip?: VideoClipItemProps['renderClip']
}

/**
 * One row of clips, positioned absolutely at their timeline offsets.
 *
 * Absolute rather than a flex row: clips must sit at their true timeline
 * positions even when one is being dragged out of order, and a flex row moves
 * every sibling the moment one changes width.
 *
 * @experimental
 */
export function VideoTrack(props: VideoTrackProps) {
  const theme = resolveTheme(props.theme)
  const height = props.heightPx ?? 56
  const contentWidth = props.placements.length
    ? usToPx(props.placements[props.placements.length - 1]!.end, props.view)
    : 0

  return (
    <View
      style={[
        styles.track,
        { height, width: contentWidth, backgroundColor: theme.background },
        props.style,
      ]}
    >
      {props.placements.map((placement) => (
        <VideoClipItem
          key={placement.clip.id}
          placement={placement}
          view={props.view}
          selected={props.selection?.includes(placement.clip.id)}
          heightPx={height}
          provider={props.provider}
          theme={props.theme}
          renderClip={props.renderClip}
        />
      ))}
    </View>
  )
}

const styles = StyleSheet.create({
  strip: { flexDirection: 'row', overflow: 'hidden' },
  fill: { width: '100%', height: '100%' },
  clip: {
    position: 'absolute',
    top: 0,
    borderWidth: 1,
    borderRadius: 4,
    overflow: 'hidden',
  },
  handle: { position: 'absolute', top: 0, bottom: 0, opacity: 0.9 },
  // Above the raised selection: the line measures the clips, so it must never
  // be buried by the one that happens to be selected.
  playhead: { position: 'absolute', top: 0, width: 2, zIndex: PLAYHEAD_Z },
  track: { position: 'relative' },
})
