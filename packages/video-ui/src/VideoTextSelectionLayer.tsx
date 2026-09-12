import React, { useMemo } from 'react'
import { StyleSheet, View } from 'react-native'
import { Gesture, GestureDetector } from 'react-native-gesture-handler'
import { runOnJS, useSharedValue, type SharedValue } from 'react-native-reanimated'
import type { VideoProject, VideoTransform } from '@pictor-sdk/video-core'
import {
  commitOverlayTransform,
  draftOverlayTransform,
  type OverlayTransform,
} from './overlayTransformSession'
import {
  overlayLabel,
  overlayScreenBoxes,
  selectionForTap,
  type FittedRect,
  type PreparedSizes,
} from './textSelection'

/**
 * The touch and accessibility surface over the composed preview.
 *
 * ## Why touches and accessibility nodes are separate things here
 *
 * A tap has to pick the **visually topmost** overlay under the finger, and an
 * overlay's real shape can be rotated. Letting React Native's view hierarchy
 * decide would test axis-aligned rectangles in mount order — so a rotated
 * caption would take taps from a corner where nothing is drawn, and two
 * overlapping ones would resolve by mount order rather than paint order.
 *
 * So one gesture detector covering the preview receives every touch and asks
 * {@link selectionForTap}, which inverts the same matrix the compositor
 * concatenated against the same measured size it painted.
 *
 * The per-overlay `View`s exist for the accessibility tree only — a screen
 * reader needs one focusable node per overlay carrying its words — and are
 * `pointerEvents="none"` so they can never intercept the touch the hit test is
 * supposed to resolve. Their rectangles are the axis-aligned bound of the
 * painted box, which is right for a focus outline and wrong for a hit test,
 * which is exactly why they do not perform one.
 *
 * ## Why this is in the library, not the example
 *
 * It carries gestures and computes placement, and both belong to the library
 * rather than to a host: an example that owned them would be a second
 * implementation of the editor's most subtle behaviour, agreeing with the real
 * one until a transform convention changed.
 *
 * ## Selection is screen state
 *
 * Selecting and deselecting change what is highlighted and what the tool rail
 * acts on. They do not change the document, so a tap on empty space cannot make
 * an undo entry.
 *
 * ## The transform draft never touches the document
 *
 * Move, scale and rotate run entirely on the UI runtime and are published into
 * a shared value the *resolver* reads. Sixty dispatches a second would put
 * sixty entries in history and make undo step backwards through a drag one
 * frame at a time. On release, `commitOverlayTransform` decides whether
 * anything actually changed; a cancellation, a return to the anchor and a
 * zero-distance pan all dispatch nothing.
 */
export function VideoTextSelectionLayer(props: {
  project: VideoProject
  /** The instant the preview is showing, in project time. */
  playheadUs: number
  fitted: FittedRect
  /** Measured project-space boxes, from the renderer's prepared entries. */
  sizeOf: PreparedSizes
  /** Advances when the renderer prepares, so boxes follow a font arriving. */
  rendererRevision: number
  selectedId: string | null
  onSelect(overlayId: string): void
  onDeselect(): void
  /** A second tap on an already-selected overlay opens the editor. */
  onEdit(overlayId: string): void
  /**
   * The live gesture placement, read by the resolver on the UI runtime.
   *
   * `null` whenever nothing is being dragged, which is what makes the committed
   * document the thing being drawn the rest of the time.
   */
  draft: SharedValue<{ id: string; transform: VideoTransform } | null>
  /** One patch, on release, only when something changed. */
  onCommitTransform(overlayId: string, transform: OverlayTransform): void
}) {
  const { project, playheadUs, fitted, sizeOf, selectedId } = props

  const boxes = useMemo(
    () => overlayScreenBoxes(project, playheadUs, fitted, sizeOf),
    // `rendererRevision` is the dependency that matters: a font arriving
    // changes the measured size without changing the project or the playhead.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [project, playheadUs, fitted.x, fitted.y, fitted.width, fitted.height, props.rendererRevision],
  )

  /** The transform the gesture started from, captured once at touch-down. */
  const anchor = useSharedValue<OverlayTransform | null>(null)
  const pinch = useSharedValue(1)
  const spin = useSharedValue(0)
  const pan = useSharedValue({ x: 0, y: 0 })

  const selectedTransform = useMemo(() => {
    const overlay = project.overlays.find((o) => o.id === selectedId)
    return overlay ? (overlay.transform as OverlayTransform) : null
  }, [project.overlays, selectedId])

  const handleTap = (x: number, y: number) => {
    const hit = selectionForTap({ project, playheadUs, point: { x, y }, fitted, sizeOf })
    if (!hit) {
      props.onDeselect()
      return
    }
    // A second tap on what is already selected is the edit gesture, so
    // selecting and opening are never the same tap.
    if (hit.overlayId === selectedId) props.onEdit(hit.overlayId)
    else props.onSelect(hit.overlayId)
  }

  const commit = (id: string, transform: OverlayTransform) => {
    props.onCommitTransform(id, transform)
  }

  const tap = Gesture.Tap()
    .maxDuration(300)
    .onEnd((event) => {
      'worklet'
      runOnJS(handleTap)(event.x, event.y)
    })

  /*
    Composed, not raced: a pinch is usually also a small rotation and a small
    pan, and forcing a choice between them makes a two-finger adjustment feel
    like it is fighting back. They write to three separate shared values and are
    combined once, in `publish`.
  */
  const beginGesture = () => {
    'worklet'
    if (anchor.value !== null) return
    anchor.value = selectedTransform
    pinch.value = 1
    spin.value = 0
    pan.value = { x: 0, y: 0 }
  }

  const publish = () => {
    'worklet'
    const from = anchor.value
    const id = selectedId
    if (from === null || id === null) return
    props.draft.value = {
      id,
      transform: draftOverlayTransform({
        anchor: from,
        translationX: pan.value.x,
        translationY: pan.value.y,
        previewWidth: fitted.width,
        previewHeight: fitted.height,
        scaleFactor: pinch.value,
        rotationDelta: spin.value,
      }) as VideoTransform,
    }
  }

  const finish = (cancelled: boolean) => {
    'worklet'
    const from = anchor.value
    const current = props.draft.value
    // Cleared before anything else: whatever is decided below, the document is
    // what gets drawn from here on.
    props.draft.value = null
    anchor.value = null
    if (from === null || current === null || selectedId === null) return
    const settled = commitOverlayTransform({
      anchor: from,
      draft: current.transform as OverlayTransform,
      cancelled,
    })
    // `null` is a cancellation, a reversal to the anchor, or a gesture that
    // never moved. All three dispatch nothing.
    if (settled !== null) runOnJS(commit)(selectedId, settled)
  }

  const enabled = selectedId !== null && selectedTransform !== null

  const drag = Gesture.Pan()
    .enabled(enabled)
    .averageTouches(true)
    .onBegin(beginGesture)
    .onUpdate((event) => {
      'worklet'
      pan.value = { x: event.translationX, y: event.translationY }
      publish()
    })
    .onEnd(() => {
      'worklet'
      finish(false)
    })
    .onFinalize((_event, success) => {
      'worklet'
      // Reached when the gesture was cancelled or interrupted rather than
      // ended: the anchor is still set, so this is the cancellation path.
      if (!success && anchor.value !== null) finish(true)
    })

  const zoom = Gesture.Pinch()
    .enabled(enabled)
    .onBegin(beginGesture)
    .onUpdate((event) => {
      'worklet'
      pinch.value = event.scale
      publish()
    })
    .onEnd(() => {
      'worklet'
      finish(false)
    })
    .onFinalize((_event, success) => {
      'worklet'
      if (!success && anchor.value !== null) finish(true)
    })

  const rotate = Gesture.Rotation()
    .enabled(enabled)
    .onBegin(beginGesture)
    .onUpdate((event) => {
      'worklet'
      spin.value = event.rotation
      publish()
    })
    .onEnd(() => {
      'worklet'
      finish(false)
    })
    .onFinalize((_event, success) => {
      'worklet'
      if (!success && anchor.value !== null) finish(true)
    })

  /*
    The tap races the transforms rather than joining them, so a tap is never
    also a one-pixel drag that commits a patch. The three transforms run
    together.
  */
  const gesture = Gesture.Exclusive(Gesture.Simultaneous(drag, zoom, rotate), tap)

  return (
    <GestureDetector gesture={gesture}>
      <View style={StyleSheet.absoluteFill} collapsable={false}>
        {boxes.map((box) => {
          const selected = box.overlayId === selectedId
          return (
            <View
              key={box.overlayId}
              // Never a touch target: the detector above owns hit testing, and a
              // view here taking the press would decide it by rectangle overlap.
              pointerEvents="none"
              accessible
              accessibilityRole="button"
              accessibilityLabel={overlayLabel(project, box.overlayId)}
              accessibilityState={{ selected }}
              testID={`text-overlay-${box.overlayId}`}
              style={[
                styles.box,
                { left: box.x, top: box.y, width: box.width, height: box.height },
                selected && styles.selected,
              ]}
            />
          )
        })}
      </View>
    </GestureDetector>
  )
}

const styles = StyleSheet.create({
  box: { position: 'absolute' },
  selected: {
    borderWidth: 1.5,
    borderColor: '#ffffff',
    borderRadius: 2,
  },
})
