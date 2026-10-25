import { useVideoProject, useVideoSelection, type VideoClip } from '@pictor-sdk/video-core'
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  findNodeHandle,
  AccessibilityInfo,
  type StyleProp,
  type ViewStyle,
} from 'react-native'
import { resolveTheme, type TimelineTheme } from './components'
import { createModalFocusCoordinator } from './modalFocus'
import {
  MIN_TOUCH_TARGET_DP,
  clipListFocus,
  describeClipAction,
  describeClips,
  describeTrimHandle,
  type ClipListEvent,
  type TimelineActionName,
} from './timelineSemantics'

/**
 * The timeline as a list, for anyone the canvas cannot serve.
 *
 * ## Why a second presentation rather than better canvas nodes
 *
 * The canvas nodes are aligned to what is painted, and they are culled with it —
 * a node must not claim bounds outside its own visible representation, because
 * off-screen nodes overlap each other and lie to magnification about where the
 * thing is. That makes the canvas layer correct and incomplete: a clip scrolled
 * out of the viewport has no node, and the track is a transformed strip rather
 * than a scrollable container, so nothing brings it back.
 *
 * This is the representation that is complete. An ordinary vertical
 * `ScrollView`, one row per clip, in timeline order — so TalkBack's own
 * scroll-to-focus works, magnification pans it, and every clip is reachable
 * without a gesture anyone has to be able to perform.
 *
 * ## Why a `Modal` rather than an overlay
 *
 * Measured on a Pixel 7: an overlay rendered beside the editor left all sixteen
 * editor controls in the accessibility tree, so a screen reader walked straight
 * out of the back of it. `importantForAccessibility="no-hide-descendants"` had
 * no effect — forwarded through the shell, on a plain wrapper, and finally set
 * unconditionally as a control, which is what made it a platform finding rather
 * than a wiring mistake.
 *
 * A `Modal` creates its own window, and the platform excludes everything behind
 * a window from the active accessibility tree. The editor stays mounted — the
 * player and its surface are untouched — and simply stops being reachable.
 *
 * ## One model, two faces
 *
 * Every label here comes from `describeClips`, every trim from `trimStep`, every
 * move from `reorderTarget`, every focus decision from `clipListFocus` — the
 * same helpers the canvas path uses, and the same single dispatches. There is no
 * arithmetic in this file. A list that recomputed a trim would eventually
 * disagree with the drag by a rounding step, and the two would produce
 * structurally different projects from the same intent.
 *
 * @experimental
 */

/** @experimental */
export interface VideoClipListProps {
  /** Whether the modal window is up. */
  visible: boolean
  theme?: TimelineTheme
  style?: StyleProp<ViewStyle>
  /** Dispatch a command. The same handler the canvas layer is given. */
  onAction: (clipId: string, action: TimelineActionName) => void
  /** Name a clip's media. Position and duration are automatic. */
  labelForSource?: (clip: VideoClip) => string | null
  /**
   * Dismiss the list. Focus returns to the canvas or the opening control.
   *
   * Called at most once per opening: Android Back and the Close button share
   * this path, and both can arrive while the window is still animating.
   */
  onClose: () => void
  /** Skip the modal's animation. For a reduced-motion setting. */
  reduceMotion?: boolean
  /** Which clips the canvas is currently showing, for the closing focus rule. */
  visibleClipIds?: readonly string[]
  /** Focus this when the list closes onto nothing. */
  openControlRef?: React.RefObject<View | null>
  /** Focus this when the last clip is deleted. */
  addMediaRef?: React.RefObject<View | null>
}

/** @experimental */
export function VideoClipList(props: VideoClipListProps): React.ReactElement {
  const theme = resolveTheme(props.theme)
  const project = useVideoProject()
  const [selection] = useVideoSelection()
  const selectedId = selection[0] ?? null
  const [expanded, setExpanded] = useState<string | null>(selectedId)

  const semantics = useMemo(
    () => describeClips({ project, selectedId, labelForSource: props.labelForSource }),
    [project, selectedId, props.labelForSource],
  )

  /*
    One ref per focusable thing, keyed by what the focus rules name.

    `clipListFocus` returns a description — "the trim start control of clip b" —
    because the rule is the part worth testing and a `reactTag` is not something
    a pure function can hold. This is the lookup that turns one into the other.
  */
  const rowRefs = useRef(new Map<string, View | null>())
  const trimRefs = useRef(new Map<string, View | null>())
  const closeRef = useRef<View | null>(null)
  const scrollRef = useRef<ScrollView | null>(null)
  /** Row tops, recorded on layout, so a row can be scrolled to before focusing. */
  const rowTops = useRef(new Map<string, number>())
  const closedOnce = useRef(false)

  const nodeFor = useCallback((key: string): View | null => {
    if (key === 'close') return closeRef.current
    if (key.startsWith('row:')) return rowRefs.current.get(key.slice(4)) ?? null
    if (key.startsWith('trim:')) return trimRefs.current.get(key.slice(5)) ?? null
    if (key === 'addMedia') return props.addMediaRef?.current ?? null
    return props.openControlRef?.current ?? null
  }, [props.addMediaRef, props.openControlRef])

  const focusKey = useCallback(
    (key: string) => {
      const node = nodeFor(key)
      if (node == null) return
      /*
        Scrolled to first, then focused.

        A row below the fold can be focused without being visible, which leaves
        a magnification user reading an empty screen and a sighted helper unable
        to see what the screen reader is on.
      */
      const top = key.startsWith('row:') ? rowTops.current.get(key.slice(4)) : undefined
      if (top !== undefined) scrollRef.current?.scrollTo({ y: Math.max(0, top - 24), animated: false })
      const tag = findNodeHandle(node)
      if (tag !== null) AccessibilityInfo.setAccessibilityFocus(tag)
    },
    [nodeFor],
  )

  /*
    Opening focus is coordinated, not timed.

    A focus request lands nowhere before layout, and fails silently when it
    does — which reads as "the modal did not open" to someone who cannot see it.
    `createModalFocusCoordinator` waits for the window to report showing *and*
    the target row to report its layout, in either order, and fires once.
  */
  const focusRef = useRef(createModalFocusCoordinator({ focus: focusKey }))
  focusRef.current = useMemo(
    () => focusRef.current ?? createModalFocusCoordinator({ focus: focusKey }),
    [focusKey],
  )

  useEffect(() => {
    const coordinator = focusRef.current
    return () => {
      // A pending request outliving the component would focus a node that is
      // gone, which Android resolves by dropping focus to the window root.
      coordinator.dispose()
    }
  }, [])

  useEffect(() => {
    if (!props.visible) return
    closedOnce.current = false
    const plan = clipListFocus(project, { kind: 'open', selectedId })
    focusRef.current.open(
      plan.target === 'clip' ? `row:${plan.clipId}` : plan.target === 'addMedia' ? 'close' : 'close',
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.visible])

  const close = useCallback(() => {
    // Back and the Close button share this path, and both can arrive while the
    // window is still animating.
    if (closedOnce.current) return
    closedOnce.current = true
    focusRef.current.close()
    props.onClose()
  }, [props])

  const applyFocus = useCallback(
    (event: ClipListEvent, after: typeof project) => {
      /*
        Moved explicitly, because Android will not.

        When the view holding focus disappears — a deleted row, a reordered one —
        focus drops to the window root, and a person is returned to the top of
        the screen having edited something in the middle of a timeline.
      */
      const plan = clipListFocus(after, event)
      focusKey(
        plan.target === 'clip'
          ? `row:${plan.clipId}`
          : plan.target === 'trim'
            ? `trim:${plan.clipId}:${plan.edge}`
            : plan.target === 'addMedia'
              ? 'addMedia'
              : 'openList',
      )
    },
    [focusKey],
  )

  const perform = useCallback(
    (clipId: string, action: TimelineActionName) => {
      // The project before the command, for the rules that need a neighbour
      // that is about to stop existing.
      const before = project
      props.onAction(clipId, action)
      if (action === 'delete') applyFocus({ kind: 'delete', clipId }, before)
      else if (action === 'moveEarlier' || action === 'moveLater') {
        applyFocus({ kind: 'reorder', clipId }, before)
      } else if (action.startsWith('trim')) {
        applyFocus(
          { kind: 'trim', clipId, edge: action.startsWith('trimStart') ? 'start' : 'end' },
          before,
        )
      }
    },
    [project, props, applyFocus],
  )

  return (
    <Modal
      visible={props.visible}
      transparent
      /*
        Its own window, which is the whole point.

        The platform excludes everything behind an active window from the
        accessibility tree, which is what an overlay could not achieve here: see
        the note at the top of this file.
      */
      animationType={props.reduceMotion === true ? 'none' : 'fade'}
      // Android Back, through the same path as the Close button.
      onRequestClose={close}
      onShow={() => focusRef.current.shown()}
      statusBarTranslucent
    >
      {/* The backdrop, kept: the editor is still visible behind the list. */}
      <View style={styles.backdrop}>
    <View style={[styles.root, { backgroundColor: theme.background }, props.style]}>
      <View style={styles.header}>
        <Text style={[styles.title, { color: theme.text }]} accessibilityRole="header">
          Clips
        </Text>
        <Control
          ref={closeRef}
          label="Close clip list"
          theme={theme}
          onPress={close}
        />
      </View>

      {/*
        An ordinary ScrollView, deliberately.

        TalkBack scrolls a list to bring a focused item into view and
        magnification pans one; both behaviours come from using the normal
        container rather than reproducing its semantics on something else.
      */}
      <ScrollView
        ref={scrollRef}
        style={styles.scroll}
        contentContainerStyle={styles.content}
        accessibilityLabel="Clips, in timeline order"
      >
        {semantics.map((node) => {
          const clip = project.clips.find((c) => c.id === node.clipId)
          if (clip === undefined) return null
          const open = expanded === node.clipId
          return (
            <View
              key={node.clipId}
              style={[styles.row, { borderColor: theme.clipBorder }]}
              onLayout={(event) => {
                // Two facts, coordinated: the window says when it is showing,
                // the row says when it exists. Focus goes when both are true.
                rowTops.current.set(node.clipId, event.nativeEvent.layout.y)
                focusRef.current.laidOut(`row:${node.clipId}`)
              }}
            >
              <Pressable
                ref={(view) => {
                  rowRefs.current.set(node.clipId, view)
                }}
                accessible
                accessibilityRole="button"
                accessibilityLabel={node.label}
                accessibilityHint={node.hint}
                accessibilityState={{ selected: node.selected }}
                accessibilityActions={node.actions.map((name) => ({
                  name,
                  label: ACTION_LABELS[name],
                }))}
                onAccessibilityAction={(event) =>
                  perform(node.clipId, event.nativeEvent.actionName as TimelineActionName)
                }
                onPress={() => {
                  // Through the same handler the actions use, so selecting from
                  // the list and selecting on the canvas do the same thing —
                  // including centring the timeline, which the host owns.
                  perform(node.clipId, 'select')
                  setExpanded(node.clipId)
                }}
                style={styles.rowMain}
              >
                <Text style={[styles.rowLabel, { color: theme.text }]} numberOfLines={2}>
                  {node.label}
                </Text>
                {node.selected && (
                  // State is announced by the platform from
                  // `accessibilityState`; this is the same fact for anyone not
                  // using a screen reader, so it is never colour alone.
                  <Text style={[styles.badge, { color: theme.handle }]}>Selected</Text>
                )}
              </Pressable>

              <View style={styles.controls}>
                <Control
                  label="Move earlier"
                  accessibilityLabel={describeClipAction('moveEarlier', node.position, node.count)}
                  theme={theme}
                  onPress={() => perform(node.clipId, 'moveEarlier')}
                />
                <Control
                  label="Move later"
                  accessibilityLabel={describeClipAction('moveLater', node.position, node.count)}
                  theme={theme}
                  onPress={() => perform(node.clipId, 'moveLater')}
                />
                <Control
                  label={open ? 'Hide trim controls' : 'Trim'}
                  accessibilityLabel={describeClipAction(
                    open ? 'hideTrim' : 'trim',
                    node.position,
                    node.count,
                  )}
                  theme={theme}
                  expanded={open}
                  onPress={() => setExpanded(open ? null : node.clipId)}
                />
                <Control
                  label="Delete clip"
                  accessibilityLabel={describeClipAction('delete', node.position, node.count)}
                  theme={theme}
                  onPress={() => perform(node.clipId, 'delete')}
                />
              </View>

              {open && (
                <View style={styles.trim}>
                  {(['start', 'end'] as const).map((edge) => {
                    const handle = describeTrimHandle(clip, edge)
                    return (
                      <View key={edge} style={styles.trimRow}>
                        <Text style={[styles.trimLabel, { color: theme.text }]}>
                          {/* The value beside the name, so it is readable
                              without focusing the control. */}
                          {handle.label} {handle.value}
                        </Text>
                        <View
                          ref={(view) => {
                            trimRefs.current.set(`${node.clipId}:${edge}`, view)
                          }}
                          style={styles.trimButtons}
                        >
                          <Control
                            label={`${handle.label} earlier`}
                            theme={theme}
                            compact
                            onPress={() =>
                              perform(
                                node.clipId,
                                edge === 'start' ? 'trimStartEarlier' : 'trimEndEarlier',
                              )
                            }
                          />
                          <Control
                            label={`${handle.label} later`}
                            theme={theme}
                            compact
                            onPress={() =>
                              perform(node.clipId, edge === 'start' ? 'trimStartLater' : 'trimEndLater')
                            }
                          />
                        </View>
                      </View>
                    )
                  })}
                </View>
              )}
            </View>
          )
        })}
      </ScrollView>
    </View>
      </View>
    </Modal>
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

const Control = React.forwardRef<View, {
  label: string
  /** Spoken name, when the visible text is too short to say what it acts on. */
  accessibilityLabel?: string
  theme: TimelineTheme
  onPress: () => void
  compact?: boolean
  expanded?: boolean
}>(function Control(
  { label, accessibilityLabel, theme, onPress, compact = false, expanded },
  ref,
) {
  return (
    <Pressable
      ref={ref}
      accessibilityRole="button"
      // Separate from the visible text, which has a button's width to fit in.
      // See `describeClipAction`: four identical labels per row is four times
      // the same announcement with nothing to tell them apart.
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={expanded === undefined ? undefined : { expanded }}
      onPress={onPress}
      // The floor is on the control itself rather than on a hitSlop: a slop is
      // invisible to the accessibility tree, so a node would report a target
      // smaller than the one a finger actually has.
      style={[styles.control, { borderColor: theme.clipBorder }, compact && styles.controlCompact]}
    >
      <Text style={[styles.controlLabel, { color: theme.text }]}>{label}</Text>
    </Pressable>
  )
})

const styles = StyleSheet.create({
  backdrop: { backgroundColor: 'rgba(0,0,0,0.6)', flex: 1, paddingTop: 48 },
  root: { flex: 1 },
  header: {
    alignItems: 'center',
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  title: { fontSize: 20, fontWeight: '700' },
  scroll: { flex: 1 },
  content: { paddingBottom: 32, paddingHorizontal: 12 },
  row: { borderRadius: 12, borderWidth: 1, marginBottom: 10, padding: 10 },
  // Grows with the label rather than clipping it, so a long source name and a
  // large font scale both survive.
  rowMain: { justifyContent: 'center', minHeight: MIN_TOUCH_TARGET_DP, paddingVertical: 4 },
  rowLabel: { fontSize: 15, fontWeight: '600' },
  badge: { fontSize: 13, fontWeight: '600', marginTop: 2 },
  controls: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 },
  control: {
    alignItems: 'center',
    borderRadius: 10,
    borderWidth: 1,
    justifyContent: 'center',
    minHeight: MIN_TOUCH_TARGET_DP,
    minWidth: MIN_TOUCH_TARGET_DP,
    paddingHorizontal: 12,
  },
  controlCompact: { paddingHorizontal: 10 },
  controlLabel: { fontSize: 14 },
  trim: { gap: 10, marginTop: 10 },
  trimRow: { gap: 6 },
  trimLabel: { fontSize: 14, fontWeight: '600' },
  trimButtons: { flexDirection: 'row', gap: 8 },
})
