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
  type Span,
  type ThumbnailProvider,
  type TimelineViewport,
} from '@pictor-sdk/video-core'
import React, { useCallback, useMemo, useState, type ReactNode } from 'react'
import { StyleSheet, TextInput, View, type StyleProp, type ViewStyle } from 'react-native'
import Animated, {
  runOnJS,
  useAnimatedReaction,
  useSharedValue,
  useAnimatedProps,
  useAnimatedStyle,
  type SharedValue,
} from 'react-native-reanimated'
import { filmstripTranslate, filmstripWidth } from './trimFilmstrip'
import type { TrimStrip } from './useTimelineGestures'
import {
  SELECTED_Z,
  badgeText,
  trimHandleShift,
  trimShift,
  trimWidthDelta,
  type TrimVisualValue,
} from './trimVisual'

/**
 * How far beyond the viewport a filmstrip is mounted.
 *
 * Half a viewport at a typical width: enough that a fling or a fast seek finds
 * frames already decoded, and not so much that the saving disappears.
 */
const STRIP_OVERSCAN_PX = 200

/**
 * The extra distance a strip must travel before it is released.
 *
 * The gap between mounting and releasing, so the few pixels of reversal that
 * ordinary playback and a hesitant scrub produce cost no mounting at all.
 */
const STRIP_HYSTERESIS_PX = 200

/**
 * The most filmstrips mounted at once, in total.
 *
 * A ceiling for the low-zoom case, where a viewport genuinely contains hundreds
 * of clips and no viewport rule can bound them.
 *
 * The real bound is **budget plus active pins**: the selected or trimming clip
 * is always prepared, so a selection far off screen costs at most one slot
 * beyond this number.
 */
const STRIP_BUDGET = 24

/**
 * How much nearer the centre a clip must be to take a mounted strip's slot.
 *
 * Two clips either side of the viewport centre are within a pixel of each other
 * as the playhead passes between them, and without a margin they would exchange
 * the last slot on every frame the scroll wobbles — two decodes per exchange,
 * for no visible difference.
 */
const STRIP_TIE_SLACK_PX = 32

/** A `Text` cannot take a shared value; a read-only input's `text` prop can. */
const AnimatedTextInput = Animated.createAnimatedComponent(TextInput)
import { resolveTheme, VideoThumbnailStrip, type TimelineTheme } from './components'
import type { Rect } from './editorLayout'
import { TYPE } from './tokens'
import { trackTranslateX } from './useTimelineGestures'
import {
  TIMELINE_DIAGNOSTICS,
  countEvent,
  countLevel,
  setLevel,
  timelineCounters,
} from './timelineCounters'
import {
  clipWindow,
  sameWindow,
  type ClipExtent,
  type ClipWindow,
} from './clipWindow'
import {
  MIN_TOUCH_TARGET_DP,
  describeClips,
  type ClipSemantics,
  type TimelineActionName,
} from './timelineSemantics'

/**
 * A timeline whose playhead does not move.
 *
 * The track scrolls beneath a line fixed at the horizontal centre — measured on
 * the reference at x 539 px against a 205.5 dp centre. Everything positional
 * therefore derives from one number, the playhead time, through
 * `centeredScrollPx` in `@pictor-sdk/video-core`; this component owns no arithmetic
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
 * ## The scroll can live on the UI thread
 *
 * Pass `playheadValue` and the track is translated by a Reanimated style rather
 * than by React's `left`. A player's position is sampled ten times a second, and
 * re-rendering the whole editor at that rate to move a track is both wasteful
 * and visibly steppy; with a shared value the clips are laid out once, in
 * content coordinates, and the container slides every frame.
 *
 * The one thing that costs: **off-screen clips are no longer skipped**, because
 * React does not know the scroll offset any more. For the eight-clip projects
 * this editor is built for that is a few extra views; a host with a hundred
 * clips should leave `playheadValue` unset and accept the renders.
 *
 * ## No expanded state
 *
 * The reference has no collapsed/expanded timeline to animate between: it is
 * always visible. One less transition to build, and one less state to get wrong.
 *
 * @experimental
 */

/**
 * A handle as the timeline drew it, with the identity of the render that drew it.
 *
 * `seq` is what makes "the same entry" checkable rather than inferable. Two
 * rects that happen to hold equal numbers are not evidence of a shared source;
 * two rects carrying the same sequence are the same object, published once.
 *
 * @experimental
 */
export interface DrawnHandle {
  clipId: string
  edge: 'start' | 'end'
  contentX: number
  width: number
  /** The publication this entry belongs to. Rises once per change. */
  seq: number
}

/** Kept for callers that had the older, unstamped shape. @experimental */
export type PublishedHandle = DrawnHandle

/** How far a selection's handles reach beyond the clip, in dp. @experimental */
export const TRIM_HANDLE_WIDTH = 31

/**
 * The accent outline on a selected clip. Measured at 2 dp, full surround.
 *
 * Applied at the same width whether or not the clip is selected — transparent
 * when it is not — so selection changes a *colour* and never a box. A border
 * that appeared on selection would inset the thumbnail strip by 2 dp at the
 * moment of selecting, which is a layout shift disguised as a highlight.
 *
 * @experimental
 */
export const SELECTION_BORDER = 2

/**
 * Where a trim handle sits, given the clip it belongs to.
 *
 * Handles are drawn **outside** their clip — the start handle to its left, the
 * end handle to its right — reaching over the neighbours rather than inside the
 * clip's own body. That is what makes the clip's first and last frames still
 * touchable, and it is why the two edges are not mirror images of one number:
 *
 *     start: [clipLeft - width, clipLeft]
 *     end:   [clipRight,        clipRight + width]
 *
 * One definition, used by the paint, by the published rect and by the hit test.
 * The offset is easy to state and easy to get subtly wrong in one of three
 * places, and a start handle published as `[clipLeft, clipLeft + width]` looks
 * entirely reasonable — it just targets the clip's body instead of the handle a
 * finger can see.
 *
 * @experimental
 */
export function trimHandleContentX(
  clipRect: { x: number; width: number },
  edge: 'start' | 'end',
  handleWidth: number = TRIM_HANDLE_WIDTH,
): { contentX: number; width: number } {
  'worklet'
  return {
    contentX: edge === 'start' ? clipRect.x - handleWidth : clipRect.x + clipRect.width,
    width: handleWidth,
  }
}

/** @experimental */
export interface VideoCenteredTimelineProps {
  /** The rect the shell allotted to the track. */
  rect: Rect
  /** Horizontal scale. The one number a zoom gesture changes. */
  pxPerSecond?: number
  playheadUs: Micros
  /**
   * Drive the scroll from the UI thread.
   *
   * When set, `playheadUs` is used only for the initial layout and the value
   * here decides where the track sits on each frame. See the note above.
   */
  playheadValue?: SharedValue<Micros>
  /**
   * Where this component actually drew the selected clip's handles.
   *
   * Written during render, in the track's **content** coordinates — the same
   * numbers the handle views are positioned with, from the same
   * `centeredClipRect` call, on the same line. A consumer that recomputed them
   * would be reproducing a layout rather than reading it, and any difference in
   * viewport width or placement between the two would move the hit target away
   * from the yellow rectangle without either side being obviously wrong.
   */
  handleRects?: SharedValue<DrawnHandle[]>
  /**
   * Draw a hairline at each handle's centre, from the published rects.
   *
   * **Development only, and off by default.** It exists to answer one question
   * by looking rather than by arithmetic: does the rect the arena will accept
   * sit where the handle is painted. Kept because that question recurs whenever
   * the layout changes, and a diagnostic that has to be rewritten each time is
   * one nobody reaches for.
   *
   * A host must not ship it: it paints a magenta line over the timeline.
   */
  showHandleProbe?: boolean
  provider?: ThumbnailProvider
  theme?: TimelineTheme
  style?: StyleProp<ViewStyle>
  /** Replace a clip's body, keeping its position and the selection chrome. */
  renderClip?: (state: {
    placement: ClipPlacement
    selected: boolean
    rect: { x: number; width: number }
  }) => ReactNode
  /**
   * The in-flight trim, when one is running.
   *
   * Supplied by the gesture hook. While it is active the clip body, the handles
   * and the clips after the dragged one paint from it on the UI runtime, so a
   * drag moves at display cadence without a store command or a React render.
   */
  trim?: TrimVisualValue
  /**
   * The filmstrip a running trim presents from, straight from the hook.
   *
   * Present only while a drag is in flight, so the wider strip is mounted for
   * exactly as long as it is being slid and the committed strip takes over on
   * release.
   */
  trimStrip?: TrimStrip | null
  /** Replace the trim handles. Receives each one's rect, already offset. */
  renderHandle?: (state: {
    edge: 'start' | 'end'
    x: number
    width: number
    height: number
  }) => ReactNode
  /**
   * Perform an accessible action on a clip.
   *
   * The timeline is drawn, so nothing in it is reachable without this: a screen
   * reader sees a canvas, and select, trim, move and delete have no gesture a
   * person using one can perform. Supplying this puts a labelled, focusable node
   * over each clip carrying those actions.
   *
   * Omitted leaves the timeline as it was — decorative, and unusable by a screen
   * reader. That is a defect rather than a mode, and it is a prop only because a
   * host has to say which commands it wants dispatched.
   */
  onClipAction?: (clipId: string, action: TimelineActionName) => void
  /** Name a clip's media, for its label. Position and duration are automatic. */
  labelForSource?: (clip: ClipPlacement['clip']) => string | null
}

/**
 * The accessible face of a drawn timeline.
 *
 * One focusable node per clip, positioned over what Skia painted, carrying the
 * label, the selected state and the actions. The canvas underneath is hidden
 * from the tree entirely — filmstrip frames, handles and the playhead are
 * decoration, and a screen reader that stops on each of them would make the
 * timeline slower to traverse than it is unusable now.
 */
function ClipAccessibilityNode({
  semantics,
  rect,
  height,
  onAction,
}: {
  semantics: ClipSemantics
  rect: { x: number; width: number }
  height: number
  onAction: (clipId: string, action: TimelineActionName) => void
}) {
  const actions = useMemo(
    () =>
      semantics.actions.map((name) => ({ name, label: ACTION_LABELS[name] })),
    [semantics.actions],
  )
  return (
    <View
      accessible
      accessibilityRole="button"
      accessibilityLabel={semantics.label}
      accessibilityHint={semantics.hint}
      // Selection is state, not a word appended to the label: a screen reader
      // announces it in the user's own language and settings.
      accessibilityState={{ selected: semantics.selected }}
      accessibilityActions={actions}
      onAccessibilityAction={(event) => {
        onAction(semantics.clipId, event.nativeEvent.actionName as TimelineActionName)
      }}
      style={{
        position: 'absolute',
        left: rect.x,
        width: rect.width,
        top: 0,
        // The band is 54 dp; the node is grown to the touch-target floor and
        // centred on it, so the focus rectangle a screen reader draws is one a
        // finger can also land on.
        height: Math.max(height, MIN_TOUCH_TARGET_DP),
        marginTop: Math.min(0, (height - MIN_TOUCH_TARGET_DP) / 2),
      }}
    />
  )
}

const ACTION_LABELS: Record<TimelineActionName, string> = {
  select: 'Select',
  trimStartEarlier: 'Trim start earlier',
  trimStartLater: 'Trim start later',
  trimEndEarlier: 'Trim end earlier',
  trimEndLater: 'Trim end later',
  moveEarlier: 'Move earlier',
  moveLater: 'Move later',
  delete: 'Delete clip',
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

  const animated = props.playheadValue !== undefined

  const view: TimelineViewport = useMemo(
    () => ({
      pxPerSecond: props.pxPerSecond ?? DEFAULT_PX_PER_SECOND,
      widthPx: props.rect.width,
      // Derived, never tracked separately: two values that must agree can
      // disagree, and the symptom is a playhead drifting off centre.
      //
      // When the container carries the scroll, this is zero: the clips are laid
      // out in content coordinates and the transform supplies the offset, so
      // adding it here as well would apply it twice.
      scrollPx: animated
        ? 0
        : centeredScrollPx(props.playheadUs, {
            pxPerSecond: props.pxPerSecond ?? DEFAULT_PX_PER_SECOND,
            widthPx: props.rect.width,
            scrollPx: 0,
          }),
    }),
    [props.pxPerSecond, props.rect.width, props.playheadUs, animated],
  )

  const contentWidth = centeredContentWidthPx(durationUs, view)
  const height = props.rect.height

  /*
    Which clips get a filmstrip.

    The rule lives in `clipWindow` and is not repeated here: this supplies the
    extents the layout already produced and takes the answer back. A hundred
    clips used to mount a hundred strips and kill the app, because the old cull
    was guarded by `!animated` and the editor always animates.
  */
  const extents = useMemo<ClipExtent[]>(
    () =>
      placements.map((placement) => {
        // Straight from `centeredClipRect`, at scroll zero, so nothing here
        // re-derives where a clip is.
        const rect = centeredClipRect(placement, { ...view, scrollPx: 0 })
        return { startPx: rect.x, widthPx: rect.width }
      }),
    [placements, view],
  )

  /**
   * The clip whose strip must survive wherever it is.
   *
   * Derived from the selection, which is also what a trim gesture acts on — so
   * the pin follows a gesture for its whole duration and is released the moment
   * the selection changes, the clip is deleted, or the component unmounts. There
   * is no separate pin lifetime to get wrong, which is the point: a pin held by
   * its own flag is a pin something has to remember to clear.
   */
  const pinned = useMemo(() => {
    const selectedIndex = placements.findIndex((p) => selection.includes(p.clip.id))
    return selectedIndex < 0 ? null : selectedIndex
  }, [placements, selection])

  /**
   * The generation a committed window belongs to.
   *
   * `extents` is a fresh array whenever zoom, reorder, a trim commit, an
   * insertion, a deletion, a resize or an orientation change moves every clip at
   * once — so its identity *is* the generation, and a second memo to manufacture
   * one would only be another thing to keep in step.
   *
   * Those changes invalidate a committed window's **indices**, not merely its
   * contents: index 7 after a deletion is a different clip, and holding the old
   * window would keep a strip mounted for something that is no longer there.
   */
  const extentsGeneration = extents

  const windowInputs = { extents, pinned, viewportWidthPx: view.widthPx }
  const inputsValue = useSharedValue(windowInputs)
  inputsValue.value = windowInputs

  /*
    Counted on the UI runtime, into a shared value.

    A worklet writing to a captured plain object writes to its own copy, so the
    increments never arrive — measured as `evaluations: 0` after six traversals.
    Only a shared value crosses.
  */
  const evaluationsValue = useSharedValue(0)
  const publishedValue = useSharedValue<ClipWindow | null>(null)
  const [committed, setCommitted] = useState<{ generation: object; window: ClipWindow } | null>(null)

  /*
    Recomputed synchronously when the inputs change, not on the next frame.

    Zoom, reorder, a trim commit, an insertion, a deletion, a viewport resize and
    an orientation change all move every extent at once. Waiting for the
    animated reaction to notice would show one render of the old window against
    the new layout.
  */
  const immediate = useMemo(
    () =>
      clipWindow({
        extents,
        scrollPx: centeredScrollPx(props.playheadUs, view),
        viewportWidthPx: view.widthPx,
        overscanPx: STRIP_OVERSCAN_PX,
        hysteresisPx: STRIP_HYSTERESIS_PX,
        retained: null,
        retainedTiles: committed?.window.tiles,
        tieSlackPx: STRIP_TIE_SLACK_PX,
        pinned,
        maxTiles: STRIP_BUDGET,
      }),
    // `committed` is deliberately absent: it seeds the tie-break and must not
    // make this recompute, or a publication would immediately invalidate itself.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [extents, view, props.playheadUs, pinned],
  )

  const publish = useCallback(
    (next: ClipWindow) => {
      if (TIMELINE_DIAGNOSTICS) {
        // The evaluation count rides along with the publication, which is the
        // only crossing there is: the count arrives with the thing it counted.
        timelineCounters.evaluations = evaluationsValue.value
        countEvent('publications')
        if (next.budgetExceeded) countEvent('budgetExceededFrames')
        setLevel('tiles', next.tiles.length)
      }
      setCommitted({ generation: extentsGeneration, window: next })
    },
    // `evaluationsValue` is a shared value: its identity is stable and reading
    // `.value` in a callback is the intended use, not a dependency.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [extentsGeneration],
  )

  React.useEffect(() => {
    if (!TIMELINE_DIAGNOSTICS) return
    countEvent('generations')
  }, [extentsGeneration])

  React.useEffect(() => {
    if (!TIMELINE_DIAGNOSTICS) return
    countLevel('pins', pinned === null ? 0 : 1)
    return () => countLevel('pins', pinned === null ? 0 : -1)
  }, [pinned])

  useAnimatedReaction(
    () => (props.playheadValue ? props.playheadValue.value : null),
    (playheadUs) => {
      if (playheadUs === null) return
      if (TIMELINE_DIAGNOSTICS) {
        evaluationsValue.value += 1
      }
      const inputs = inputsValue.value
      const next = clipWindow({
        extents: inputs.extents,
        // The same one number the transform uses; no second scroll model.
        scrollPx: playheadUs * (view.pxPerSecond / 1_000_000),
        viewportWidthPx: inputs.viewportWidthPx,
        overscanPx: STRIP_OVERSCAN_PX,
        hysteresisPx: STRIP_HYSTERESIS_PX,
        retained: publishedValue.value,
        retainedTiles: publishedValue.value ? publishedValue.value.tiles : undefined,
        tieSlackPx: STRIP_TIE_SLACK_PX,
        pinned: inputs.pinned,
        maxTiles: STRIP_BUDGET,
      })
      /*
        Compared on the UI runtime, before crossing.

        A JavaScript callback that receives every scroll position and discards
        the duplicates is still per-frame bridge traffic — the comparison has to
        happen on this side of it.
      */
      if (sameWindow(publishedValue.value, next)) return
      publishedValue.value = next
      runOnJS(publish)(next)
    },
    [view.pxPerSecond, publish],
  )

  /*
    The committed window, or the synchronous one until a publication arrives.

    Never empty in between: the previous window stays mounted until its
    replacement commits, which is what keeps a strip from blanking for a render.
  */
  const active =
    committed !== null && committed.generation === extentsGeneration ? committed.window : immediate
  const tiled = useMemo(() => new Set(active.tiles), [active])

  /**
   * The handles, as drawn.
   *
   * Collected while rendering and published after, so there is exactly one
   * computation of where a handle is and both the paint and the hit test read
   * it.
   */
  const drawnHandles: DrawnHandle[] = []

  /**
   * The publication this render belongs to.
   *
   * Bumped when the rects change, and stamped onto each entry, so a consumer can
   * say *which* publication it is holding rather than comparing coordinates and
   * hoping.
   */
  const publishSeq = React.useRef(0)
  const lastSignature = React.useRef('')

  /*
    One node per clip, and nothing else in the tree.

    Built from the same placements the paint uses, so a label can never describe
    a clip that is somewhere else. `describeClips` decides what is said and what
    can be done; this only positions it.
  */
  const semantics = useMemo(
    () =>
      props.onClipAction === undefined
        ? []
        : describeClips({
            project,
            selectedId: selection[0] ?? null,
            labelForSource: props.labelForSource,
          }),
    [project, selection, props.onClipAction, props.labelForSource],
  )

  return (
    <View style={[styles.root, props.style]} pointerEvents="box-none">
      <Track
        playheadValue={props.playheadValue}
        pxPerSecond={view.pxPerSecond}
      >
      {/*
        The accessible layer, over the drawn one.

        Positioned from the same `centeredClipRect` the paint uses, and rendered
        before the clips so it sits under them for touch while still preceding
        them in the tree — focus order then follows timeline order, which is what
        the visual order is too.

        The painted clips below are hidden from the tree entirely: filmstrip
        frames, handles and the playhead are decoration, and a screen reader
        stopping on each of them would make a timeline slower to traverse than
        the one that has no nodes at all.
      */}
      {semantics.length > 0 && (
        <View
          style={StyleSheet.absoluteFill}
          pointerEvents="box-none"
          accessibilityRole="list"
          accessibilityLabel="Timeline"
        >
          {placements.map((placement, index) => {
            const node = semantics[index]
            if (node === undefined) return null
            const rect = centeredClipRect(placement, view)
            /*
              Culled with the paint, deliberately.

              A node must not claim bounds outside its own visible
              representation: off-screen nodes overlap each other, lie to
              magnification about where the thing is, and describe a clip a
              sighted user cannot see either. Reachability is not their job —
              `VideoClipList` is the gesture-independent representation, and
              every clip is reachable there by ordinary scrolling.

              This layer exists so a clip that *is* on screen can be focused
              where it is drawn, which is what keeps magnification and TalkBack
              agreeing about the canvas.
            */
            if (!animated && (rect.x > view.widthPx || rect.x + rect.width < 0)) return null
            return (
              <ClipAccessibilityNode
                key={'a11y-' + placement.clip.id}
                semantics={node}
                rect={rect}
                height={height}
                onAction={props.onClipAction!}
              />
            )
          })}
        </View>
      )}
      {/*
        Partitioned on selection, not on the drag.

        Prefix clips and follower clips are the same component — a plain view
        with no hooks — and the only difference between them is that the
        followers sit inside one animated group. The selected clip is mounted as
        the sole `ActiveClip` and stays mounted while the selection lasts, so a
        trim touch-down mounts nothing and registers no mapper.

        Rendered last so the selection paints over its neighbours, which is what
        lets a handle reach past its own clip's edges. `zIndex` as well as order,
        deliberately: neither is dependable alone across platforms. Publication
        is unaffected because only the selected clip has handles, so the ordering
        cannot reorder the rects that get published.
      */}
      {(() => {
        const drawable = placements
          .map((placement, index) => ({ placement, index, rect: centeredClipRect(placement, view) }))
          // Off-screen by more than a viewport: nothing to draw, and a long
          // project should not mount a hundred thumbnail strips. Only possible
          // when React knows the scroll; see the note on `playheadValue`.
          .filter(({ rect }) => animated || !(rect.x > view.widthPx || rect.x + rect.width < 0))

        const selectedIndex = placements.findIndex((p) => selection.includes(p.clip.id))
        const active = selectedIndex < 0 ? undefined : drawable.find((d) => d.index === selectedIndex)
        const before = drawable.filter((d) => selectedIndex < 0 || d.index < selectedIndex)
        const after = selectedIndex < 0 ? [] : drawable.filter((d) => d.index > selectedIndex)

        const staticClip = ({ placement, index, rect }: (typeof drawable)[number]) => (
          <View
            key={placement.clip.id}
            /*
              Hidden from the accessibility tree, once there is a real node.

              A filmstrip is a dozen images, and every one of them would
              otherwise be a focus stop describing nothing. Traversing a
              three-clip timeline would take forty swipes to reach the same
              information one labelled node carries.
            */
            importantForAccessibility={
              props.onClipAction === undefined ? 'auto' : 'no-hide-descendants'
            }
            style={StyleSheet.absoluteFill}
            pointerEvents="box-none"
          >
            <StaticClip
              placement={placement}
              rect={rect}
              tiled={tiled.has(index)}
              height={height}
              theme={theme}
              provider={props.provider}
              renderClip={props.renderClip}
            />
          </View>
        )

        /*
          Handle geometry stays here, in the parent, because publication does.

          The rects a consumer reads describe the **committed** layout, and a
          drag deliberately leaves the model alone — so during one the paint runs
          ahead of the publication and resynchronises on release. Computing them
          in the child would reorder that against the parent's collection and
          publish a frame late.
        */
        const rect = active?.rect
        const drawn = active && rect
          ? (['start', 'end'] as const).map((edge) => {
              const placed = trimHandleContentX(rect, edge)
              drawnHandles.push({
                clipId: active.placement.clip.id,
                edge,
                contentX: placed.contentX,
                width: placed.width,
                seq: publishSeq.current,
              })
              return { edge, contentX: placed.contentX, width: placed.width }
            })
          : []

        return (
          <>
            {before.map(staticClip)}
            {after.length > 0 && (
              <FollowerGroup index={selectedIndex} trim={props.trim}>
                {after.map(staticClip)}
              </FollowerGroup>
            )}
            {active && (
              <View
                key={active.placement.clip.id}
                importantForAccessibility={
                  props.onClipAction === undefined ? 'auto' : 'no-hide-descendants'
                }
                style={[StyleSheet.absoluteFill, { zIndex: SELECTED_Z }]}
                pointerEvents="box-none"
              >
                <ActiveClip
                  placement={active.placement}
                  index={active.index}
                  tiled={tiled.has(active.index)}
                  rect={active.rect}
                  selected
                  height={height}
                  theme={theme}
                  handles={drawn}
                  trim={props.trim}
                  strip={props.trimStrip}
                  renderClip={props.renderClip}
                  renderHandle={props.renderHandle}
                  provider={props.provider}
                />
              </View>
            )}
          </>
        )
      })()}

        {/*
          After the map that fills `drawnHandles`, not before it.

          JSX children evaluate in order, so a probe rendered above the clips
          mapped over an array that was still empty — there were no lines at
          all, and "the line does not bisect the handle" was true because there
          was no line. Placed here it witnesses the very entries that get
          published, inside the same transformed container as the handles, so a
          line that misses its handle means the published rect and the painted
          rect genuinely differ.
        */}
        {props.showHandleProbe
          ? drawnHandles.map((handle) => (
              // Inside the same container as the handle views, so it is subject
              // to the same transform. A line that fails to bisect its handle
              // here means the published rect is not the drawn rect.
              <View
                key={`probe-${handle.clipId}-${handle.edge}`}
                pointerEvents="none"
                style={[
                  styles.handleProbe,
                  { left: handle.contentX + handle.width / 2, height },
                ]}
              />
            ))
          : null}
      </Track>

      {/*
        Published from this render, after the map that fills the array, and by
        reference.

        Not from an effect: an effect runs after paint, so for at least one frame
        the array the arena reads is the previous render's while the handles on
        screen are this one's. They would agree most of the time and differ
        exactly when something moved — which is when a finger is on the screen.

        The `seq` is stamped onto the entries themselves and the same array is
        handed over, so a consumer holds the objects this frame painted from
        rather than a copy of their contents. `drawnHandle === arenaHandle` is
        then a fact about identity, not a coincidence of coordinates.
      */}
      {(() => {
        const signature = drawnHandles
          .map((handle) => `${handle.clipId}${handle.edge}${handle.contentX}`)
          .join('|')
        if (props.handleRects && signature !== lastSignature.current) {
          lastSignature.current = signature
          publishSeq.current += 1
          for (const handle of drawnHandles) handle.seq = publishSeq.current
          props.handleRects.value = drawnHandles
        }
        return null
      })()}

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

/**
 * The sliding container, or a plain view when nothing is driving it.
 *
 * The conversion is written out here rather than calling `usToPx`: a
 * `'worklet'` function imported from another package is not linked at the call
 * site and throws at runtime, so anything the UI thread evaluates has to be
 * local. It is the same expression `usToPx` uses — multiply before dividing, so
 * a whole number of seconds does not come back as 7.000000000000001 — and
 * `centeredTimeline.test.ts` pins the two against each other.
 */
/**
 * A clip that is not selected, drawn with no animated hooks at all.
 *
 * The whole point of the split. This renders the same body, filmstrip and
 * placeholder as {@link ActiveClip} and reaches for no shared value, so its cost
 * is a plain view whatever the timeline is doing. A hundred clips mount a
 * hundred of these and still register no mappers.
 *
 * It carries no handles and no badge, because only the selected clip has either.
 */
function StaticClip(props: {
  placement: ClipPlacement
  rect: Span
  height: number
  theme: TimelineTheme
  tiled: boolean
  provider?: ThumbnailProvider
  renderClip?: (args: { placement: ClipPlacement; selected: boolean; rect: Span }) => ReactNode
}) {
  const { rect, placement, height, theme } = props
  if (props.renderClip) {
    return <>{props.renderClip({ placement, selected: false, rect })}</>
  }
  return (
    <View
      // Painted, never touched: the arena hit-tests from published rects on the
      // UI thread, so a body that swallowed touches would only stop a
      // neighbouring clip being selected.
      pointerEvents="none"
      style={[
        styles.clip,
        {
          left: rect.x,
          width: rect.width,
          height,
          backgroundColor: theme.clip,
          borderColor: 'transparent',
        },
      ]}
    >
      {props.tiled ? (
        <CountedStrip
          clip={placement.clip}
          widthPx={Math.max(0, rect.width - SELECTION_BORDER * 2)}
          heightPx={Math.max(0, height - SELECTION_BORDER * 2)}
          provider={props.provider}
        />
      ) : (
        <View
          style={[
            styles.stripPlaceholder,
            { backgroundColor: theme.clip, borderColor: theme.clipBorder },
          ]}
        />
      )}
    </View>
  )
}

/**
 * Every clip after the dragged one, moved by one number.
 *
 * `trimShift` gives the same value to every index past the dragged clip, which
 * is what makes a single transform correct rather than merely cheap — see the
 * frozen reference. Asking it at `index + 1` reads that one value.
 *
 * Mounted whenever something is selected, so the group is already in place when
 * a drag starts and touch-down costs no mount.
 */
function FollowerGroup(props: {
  index: number
  trim?: TrimVisualValue
  children: ReactNode
}) {
  const { trim, index } = props
  const style = useAnimatedStyle(() => {
    if (!trim) return { transform: [{ translateX: 0 }] }
    return { transform: [{ translateX: trimShift(trim.value, index + 1) }] }
  })
  return (
    <Animated.View style={[StyleSheet.absoluteFill, style]} pointerEvents="box-none">
      {props.children}
    </Animated.View>
  )
}

/**
 * The selected clip, and the only one with animated hooks.
 *
 * ## Why exactly one
 *
 * A trim moves three things and nothing else: the dragged clip's width, its
 * filmstrip's translation and its badge — plus its two handles, and every clip
 * after it by one shared amount. `timelineGeometryReference.test.ts` freezes
 * that: every follower gets the *same* shift, and every clip before the dragged
 * one gets none. So a hook per clip was paying N times for a number that only
 * ever has one value.
 *
 * This component is mounted for the selected clip and stays mounted for as long
 * as the selection does. It is **not** swapped in at trim touch-down: mounting
 * three hooks and a filmstrip in the frame the finger lands would put the cost
 * exactly where it is most visible. The partition follows selection, which
 * changes when the person is not dragging.
 *
 * Everything it draws comes either from the committed layout (`rect`) or from
 * the in-flight draft (`trim`) — never from a store read during a gesture.
 */
function ActiveClip(props: {
  placement: ClipPlacement
  index: number
  rect: Span
  selected: boolean
  height: number
  theme: TimelineTheme
  handles: readonly { edge: 'start' | 'end'; contentX: number; width: number }[]
  trim?: TrimVisualValue
  strip?: TrimStrip | null
  renderClip?: (args: { placement: ClipPlacement; selected: boolean; rect: Span }) => ReactNode
  /** Whether this clip's filmstrip is mounted. See `clipWindow`. */
  tiled: boolean
  renderHandle?: (args: {
    edge: 'start' | 'end'
    x: number
    width: number
    height: number
  }) => ReactNode
  provider?: ThumbnailProvider
}) {
  const { rect, trim, placement, index, height, theme } = props
  const clipId = placement.clip.id
  const strip = props.strip && props.strip.clipId === clipId ? props.strip : null

  const stripStyle = useAnimatedStyle(() => {
    if (!strip || !trim) return { transform: [{ translateX: 0 }] }
    const t = trim.value
    // The frame at the draft in-point goes to the viewport's left edge. That is
    // the entire presentation: one translation, from one mapping.
    const at = t.active && t.clipId === clipId ? t.sourceInUs : placement.clip.sourceIn
    return { transform: [{ translateX: filmstripTranslate(strip.origin, at) }] }
  })

  const bodyStyle = useAnimatedStyle(() => {
    /*
      Both, and they are never both non-zero.

      A start drag slides this clip by the delta so its left edge stays under
      the finger, and the negative width delta puts its right edge back where it
      was; the clips after it do not move at all. An end drag is the mirror: this
      clip's left edge is pinned, its width grows, and the followers slide.

      So `trimShift` is asked here *and* by the group, at different indices, and
      exactly one of the two answers is non-zero for any given drag. Dropping it
      here on the assumption that the dragged clip never moves cost a 17168-pixel
      mismatch against the frozen `s+20` reference — the first drafted state the
      verifier reached.
    */
    if (!trim) return { width: rect.width, transform: [{ translateX: 0 }] }
    return {
      width: Math.max(0, rect.width + trimWidthDelta(trim.value, clipId)),
      transform: [{ translateX: trimShift(trim.value, index) }],
    }
  })

  /*
    The committed length, read fresh on every evaluation.

    A number rather than a formatted string, so both branches of `badgeText`
    spell a duration the same way. `placement.clip` is a new object whenever the
    project changes, so the worklet is rebuilt on a commit, an undo, a redo and
    a selection change — which is what makes the badge follow all four without
    any of them being handled separately.
  */
  const committedUs = clipDuration(placement.clip)
  const selected = props.selected
  const badgeProps = useAnimatedProps(() => {
    /*
      Only the selected clip has a badge, so only it formats one.

      The early-out is on *rendering* a badge rather than on drafting one, which
      is the distinction the old code got wrong: it skipped whenever no draft
      was active, and skipping means "update nothing", so the last drafted text
      stayed on screen. Here the clips without a badge return nothing because
      there is genuinely nothing attached, and the one clip with a badge always
      returns a text.

      It also keeps the cost where it was: one string per frame during a drag,
      not one per mounted clip.
    */
    if (!selected) return {}
    return { text: badgeText(trim ? trim.value : null, clipId, committedUs) } as never
  })

  return (
    /*
      Raised as one sibling, not handle by handle.

      A trim handle reaches past its own clip's edges by design, and on Android a
      child cannot escape a lower sibling's stacking context with its own
      `zIndex` — the handle painted underneath the next clip however high it was
      lifted. So the whole selected clip goes up together, body, surround, badge
      and both handles, and the render order puts it last among its siblings.
    */
    <View pointerEvents="box-none" style={props.selected ? { zIndex: SELECTED_Z } : undefined}>
      {props.renderClip ? (
        props.renderClip({ placement, selected: props.selected, rect })
      ) : (
        <Animated.View
          // Painted, never touched: the arena hit-tests from published rects on
          // the UI thread, so a body that swallowed touches would only stop a
          // neighbouring clip being selected.
          pointerEvents="none"
          style={[
            styles.clip,
            {
              left: rect.x,
              height,
              backgroundColor: theme.clip,
              borderColor: props.selected ? theme.clipSelected : 'transparent',
            },
            bodyStyle,
          ]}
        >
          {strip ? (
            /*
              A wider strip, slid under the body rather than moving with it.

              During a trim the body *is* the viewport — its left edge is the
              draft in-point and it already clips its overflow — so the frames
              hold still in source time and the window travels across them. The
              committed strip below is what renders the rest of the time; only
              one of the two is ever mounted, so no frame is decoded twice.
            */
            <Animated.View style={[styles.stripLayer, stripStyle]}>
              <VideoThumbnailStrip
                clip={{
                  ...placement.clip,
                  sourceIn: strip.origin.startUs,
                  sourceOut: strip.origin.endUs,
                }}
                widthPx={Math.max(1, Math.round(filmstripWidth(strip.origin)))}
                heightPx={Math.max(0, height - SELECTION_BORDER * 2)}
                provider={props.provider}
              />
            </Animated.View>
          ) : props.tiled ? (
            <CountedStrip
              clip={placement.clip}
              // Inside the border on both sides, at whatever width the border
              // is. Deriving it keeps the strip and the outline from disagreeing
              // when one of them changes.
              widthPx={Math.max(0, rect.width - SELECTION_BORDER * 2)}
              heightPx={Math.max(0, height - SELECTION_BORDER * 2)}
              provider={props.provider}
            />
          ) : (
            /*
              A deliberate placeholder, not an accidental gap.

              A clip outside the strip budget is still a clip and still occupies
              its place; leaving it transparent would read as a hole in the
              timeline rather than as a frame that has not been decoded. The fill
              is the clip colour, so the timeline stays legible at a glance and
              nothing looks broken.
            */
            <View
              style={[
                styles.stripPlaceholder,
                { backgroundColor: theme.clip, borderColor: theme.clipBorder },
              ]}
            />
          )}
          {props.selected ? (
            <AnimatedTextInput
              editable={false}
              style={[styles.badge, { color: theme.text }]}
              defaultValue={formatMicros(clipDuration(placement.clip))}
              animatedProps={badgeProps}
            />
          ) : null}
        </Animated.View>
      )}

      {/*
        Handles last and outside the clip's own view, so they can reach past its
        edges without being clipped by its overflow. They are drawn over the
        neighbours by design and carry no layout weight.
      */}
      {props.handles.map((handle) => (
        <AnimatedHandle
          key={handle.edge}
          edge={handle.edge}
          contentX={handle.contentX}
          width={handle.width}
          height={height}
          theme={theme}
          clipId={clipId}
          index={index}
          trim={trim}
          render={props.renderHandle}
        />
      ))}
    </View>
  )
}

/**
 * A trim handle that follows the draft.
 *
 * Only the end handle of the dragged clip moves with the finger; a start handle
 * stays where the packed layout pins it, and every handle on a later clip slides
 * with its clip.
 */
function AnimatedHandle(props: {
  edge: 'start' | 'end'
  contentX: number
  width: number
  height: number
  theme: TimelineTheme
  clipId: string
  index: number
  trim?: TrimVisualValue
  render?: (args: { edge: 'start' | 'end'; x: number; width: number; height: number }) => ReactNode
}) {
  const { trim, clipId, edge, index } = props
  const style = useAnimatedStyle(() => {
    if (!trim) return { transform: [{ translateX: 0 }] }
    return { transform: [{ translateX: trimHandleShift(trim.value, clipId, index, edge) }] }
  })
  if (props.render) {
    return (
      <Animated.View style={style}>
        {props.render({ edge, x: props.contentX, width: TRIM_HANDLE_WIDTH, height: props.height })}
      </Animated.View>
    )
  }
  return (
    <Animated.View
      pointerEvents="none"
      style={[
        styles.handle,
        {
          left: props.contentX,
          width: TRIM_HANDLE_WIDTH,
          height: props.height,
          backgroundColor: props.theme.clipSelected,
        },
        style,
      ]}
    >
      <View style={[styles.grip, { backgroundColor: props.theme.background }]} />
    </Animated.View>
  )
}

function Track(props: {
  playheadValue?: SharedValue<Micros>
  /**
   * Where this component actually drew the selected clip's handles.
   *
   * Written during render, in the track's **content** coordinates — the same
   * numbers the handle views are positioned with, from the same
   * `centeredClipRect` call, on the same line. A consumer that recomputed them
   * would be reproducing a layout rather than reading it, and any difference in
   * viewport width or placement between the two would move the hit target away
   * from the yellow rectangle without either side being obviously wrong.
   */
  handleRects?: SharedValue<DrawnHandle[]>
  /**
   * Draw a hairline at each handle's centre, from the published rects.
   *
   * **Development only, and off by default.** It exists to answer one question
   * by looking rather than by arithmetic: does the rect the arena will accept
   * sit where the handle is painted. Kept because that question recurs whenever
   * the layout changes, and a diagnostic that has to be rewritten each time is
   * one nobody reaches for.
   *
   * A host must not ship it: it paints a magenta line over the timeline.
   */
  showHandleProbe?: boolean
  pxPerSecond: number
  children: ReactNode
}) {
  const { playheadValue, pxPerSecond } = props
  const style = useAnimatedStyle(() => {
    if (!playheadValue) return { transform: [{ translateX: 0 }] }
    // `trackTranslateX`, not the arithmetic inlined again. The ruler applies the
    // same call, and two copies of one expression is how a tick ends up a pixel
    // away from the clip boundary it marks — which reads as a rendering artefact
    // rather than as the duplication it is.
    return { transform: [{ translateX: -trackTranslateX(playheadValue.value, pxPerSecond) }] }
  }, [pxPerSecond])

  if (!playheadValue) {
    return (
      <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
        {props.children}
      </View>
    )
  }
  return (
    <Animated.View style={[StyleSheet.absoluteFill, style]} pointerEvents="box-none">
      {props.children}
    </Animated.View>
  )
}

const DEFAULT_PX_PER_SECOND = 40

/**
 * A strip that reports its own mounting, in a diagnostics build.
 *
 * Wrapped rather than instrumented in place, because "mounted" is a React fact
 * and the strip itself should not know it is being counted. In a production
 * build the constant folds and this is the strip.
 */
function CountedStrip(props: React.ComponentProps<typeof VideoThumbnailStrip>) {
  React.useEffect(() => {
    if (!TIMELINE_DIAGNOSTICS) return
    countLevel('strips', 1)
    return () => countLevel('strips', -1)
  }, [])
  return <VideoThumbnailStrip {...props} />
}

const styles = StyleSheet.create({
  stripPlaceholder: { borderRadius: 2, borderWidth: StyleSheet.hairlineWidth, flex: 1 },
  root: { width: '100%', height: '100%', overflow: 'hidden' },
  clip: {
    position: 'absolute',
    top: 0,
    // Always present, transparent when deselected: see `SELECTION_BORDER`.
    borderWidth: SELECTION_BORDER,
    borderRadius: 4,
    overflow: 'hidden',
  },
  /**
   * The duration, inset from the clip's top-left corner as measured.
   *
   * Sized by the shared badge token rather than its own literal — this was
   * `fontSize: 10` while the reorder card's identical badge was 11, which is
   * exactly the drift the tokens exist to stop. It was missed in that pass
   * because the guard only covered four files.
   */
  badge: { position: 'absolute', left: 4, top: 3, ...TYPE.badge },
  stripLayer: { position: 'absolute', left: 0, top: 0 },
  handle: {
    position: 'absolute',
    top: 0,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 4,
  },
  grip: { width: 3, height: 16, borderRadius: 2 },
  playhead: { position: 'absolute', top: 0, width: 2, zIndex: 2 },
  handleProbe: {
    position: 'absolute',
    top: 0,
    width: 1,
    backgroundColor: '#ff00ff',
    zIndex: 3,
  },
})
