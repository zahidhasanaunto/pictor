import React, { useMemo, type ReactNode } from 'react'
import {
  StyleSheet,
  View,
  useWindowDimensions,
  type StyleProp,
  type ViewStyle,
} from 'react-native'
import { resolveTheme, type TimelineTheme } from './components'
import {
  editorLayout,
  type EditorInsets,
  type EditorLayout,
  type EditorSpacing,
  type Rect,
} from './editorLayout'

/**
 * The full-screen editor frame.
 *
 * Everything it knows about arrangement comes from {@link editorLayout}, which
 * is pure and tested across viewports — this component places absolutely
 * positioned children and nothing else. That split is deliberate: layout bugs
 * are the kind you cannot see until you hold the wrong phone, and arithmetic in
 * a component can only be checked by rendering it.
 *
 * Every region is a slot. A host that wants its own transport or rail replaces
 * that one and keeps the arrangement, and a host that wants a different
 * arrangement passes `spacing` rather than forking the component.
 *
 * **The insets come from the host.** This package does not depend on
 * `react-native-safe-area-context`, because a library that reaches for a
 * provider its consumer did not install fails at import time rather than
 * politely. The example passes them in.
 *
 * @experimental
 */

/** @experimental */
export interface VideoEditorShellProps {
  /** Safe-area insets. The host owns these; see the note above. */
  insets?: EditorInsets
  /** Override any measured height without recomputing the rest. */
  spacing?: Partial<EditorSpacing>
  /** Explicit viewport, for tests and for embedding in a smaller container. */
  size?: { width: number; height: number }
  theme?: TimelineTheme
  style?: StyleProp<ViewStyle>

  /** Floats over the preview. Back and forward actions. */
  topBar?: (rect: Rect) => ReactNode
  /** The picture. The host supplies it, so this package needs no Skia. */
  preview?: (rect: Rect) => ReactNode
  /** Play, position and history. */
  transport?: (rect: Rect) => ReactNode
  ruler?: (rect: Rect) => ReactNode
  track?: (rect: Rect) => ReactNode
  /** `Add audio`, `Add text` — one call per reserved row. */
  utilityRow?: (rect: Rect, index: number) => ReactNode
  /** The tool rail. Its geometry does not change when the contents swap. */
  rail?: (rect: Rect) => ReactNode
  /** Anything above everything else: sheets, scrims, drag previews. */
  children?: ReactNode
  /**
   * Take the whole editor out of the accessibility tree.
   *
   * For a host presenting a modal *beside* the shell rather than inside it. A
   * panel a screen reader can walk out of the back of is not a modal, and the
   * only way to stop that on Android is to remove everything else.
   */
  importantForAccessibility?: 'auto' | 'yes' | 'no' | 'no-hide-descendants'

  /** How many utility rows to reserve. */
  utilityRows?: number
  /** For tests and diagnostics: receives the computed layout. */
  onLayoutComputed?: (layout: EditorLayout) => void
}

/** @experimental */
export function VideoEditorShell(props: VideoEditorShellProps) {
  const theme = resolveTheme(props.theme)
  const window = useWindowDimensions()
  const width = props.size?.width ?? window.width
  const height = props.size?.height ?? window.height

  const layout = useMemo(
    () =>
      editorLayout({
        width,
        height,
        insets: props.insets,
        spacing: props.spacing,
        utilityRows: props.utilityRows,
      }),
    [width, height, props.insets, props.spacing, props.utilityRows],
  )

  props.onLayoutComputed?.(layout)

  return (
    <View
      style={[styles.root, { backgroundColor: theme.background }, props.style]}
      importantForAccessibility={props.importantForAccessibility}
    >
      {/* Preview first: the top bar floats over it, so paint order matters. */}
      <Region rect={layout.preview} render={props.preview} />
      <Region rect={layout.transport} render={props.transport} />
      <Region rect={layout.ruler} render={props.ruler} />
      <Region rect={layout.track} render={props.track} />
      {layout.utilityRows.map((rect, index) => (
        <View key={index} style={rectStyle(rect)} pointerEvents="box-none">
          {props.utilityRow?.(rect, index)}
        </View>
      ))}
      <Region rect={layout.rail} render={props.rail} />
      <Region rect={layout.topBar} render={props.topBar} />
      {props.children}
    </View>
  )
}

function Region(props: { rect: Rect; render?: (rect: Rect) => ReactNode }) {
  if (!props.render) return null
  return (
    <View style={rectStyle(props.rect)} pointerEvents="box-none">
      {props.render(props.rect)}
    </View>
  )
}

/**
 * A laid-out rect as a React Native style.
 *
 * Exported because it is the *only* correct translation and there is now more
 * than one caller. `Rect` speaks `x`/`y`; React Native styles speak
 * `left`/`top`, and passing a rect straight into a style silently drops the
 * position — width and height apply, the element renders at its parent's
 * origin, and nothing warns. Measured on device: the transport's undo and redo
 * both sat at x 0 with correct 32 dp sizes, while Play looked right purely
 * because its measured position happens to be (0, 0).
 *
 * @experimental
 */
export function rectStyle(rect: Rect): ViewStyle {
  return {
    position: 'absolute',
    left: rect.x,
    top: rect.y,
    width: rect.width,
    height: rect.height,
  }
}

const styles = StyleSheet.create({
  root: { flex: 1, position: 'relative', overflow: 'hidden' },
})
