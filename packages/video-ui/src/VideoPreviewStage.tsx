import React, { type ReactNode } from 'react'
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native'
import { resolveTheme, type TimelineTheme } from './components'
import { PREVIEW_ASPECT, type Rect } from './editorLayout'

/**
 * The picture, and the black around it.
 *
 * The composition itself is the host's: this package has no Skia dependency and
 * must not acquire one, so the stage sizes and centres a region and the host
 * draws into it. That is what lets the same shell serve a Skia preview, a plain
 * video view, or a still frame in a test.
 *
 * **Opaque, deliberately.** A transparent Skia canvas is backed by a TextureView,
 * and RNSkia then calls `updateTexImage` on that TextureView's own
 * `SurfaceTexture` once per rendered frame from a thread where it is not
 * attached — 289 exceptions in 15 s on a Pixel 7, and 468 HWUI composites where
 * an opaque canvas needs 138. Overlays therefore belong **inside** the host's
 * composition rather than layered over this view.
 *
 * @experimental
 */

/** @experimental */
export interface VideoPreviewStageProps {
  /** The rect the shell allotted. */
  rect: Rect
  /**
   * The source's aspect, when it differs from the project's.
   *
   * The stage is 9:16 because the project is; a landscape clip is letterboxed
   * *inside* it rather than changing its shape, so the frame does not resize
   * every time playback crosses a seam into a differently shaped source.
   */
  sourceAspect?: number
  theme?: TimelineTheme
  style?: StyleProp<ViewStyle>
  /** Draw the picture. Receives the fitted rect, in stage-local coordinates. */
  children?: ReactNode | ((fitted: Rect) => ReactNode)
}

/**
 * Fit `sourceAspect` inside the stage without distorting it.
 *
 * Exported because a host composing its own preview needs the same rect, and
 * two implementations of "fit" drift.
 *
 * @experimental
 */
export function fitInStage(rect: Rect, sourceAspect: number): Rect {
  if (!(sourceAspect > 0)) return { x: 0, y: 0, width: rect.width, height: rect.height }
  let width = rect.width
  let height = width / sourceAspect
  if (height > rect.height) {
    height = rect.height
    width = height * sourceAspect
  }
  return {
    x: (rect.width - width) / 2,
    y: (rect.height - height) / 2,
    width,
    height,
  }
}

/** @experimental */
export function VideoPreviewStage(props: VideoPreviewStageProps) {
  const theme = resolveTheme(props.theme)
  const fitted = fitInStage(props.rect, props.sourceAspect ?? PREVIEW_ASPECT)
  return (
    <View
      style={[styles.stage, { backgroundColor: theme.background }, props.style]}
      pointerEvents="box-none"
    >
      {typeof props.children === 'function' ? props.children(fitted) : props.children}
    </View>
  )
}

const styles = StyleSheet.create({
  stage: { width: '100%', height: '100%', overflow: 'hidden' },
})
