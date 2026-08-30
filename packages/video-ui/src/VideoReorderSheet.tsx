import {
  clipDuration,
  formatMicros,
  useVideoEditor,
  useVideoProject,
  useVideoStore,
  type VideoClip,
} from '@pictor/video-core'
import React, { useEffect, useMemo, useRef, type ReactNode } from 'react'
import {
  Pressable,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native'
import { resolveTheme, type TimelineTheme } from './components'
import { createReorderSession } from './reorderSession'

/**
 * Reordering, as its own screen.
 *
 * The measured reference does **not** reorder by long-pressing the track. It
 * opens a separate state that replaces the track and utility rows with a centred
 * row of uniform cards, and that choice solves a real problem: on a
 * duration-proportional track a five minute clip is fifty times wider than a six
 * second one, so dragging it is a scroll and dropping it is a guess. Uniform
 * 9:16 cards make every clip the same thing to pick up.
 *
 * Measured: cards 56 × 99 dp with a 14 dp gap, a 24 dp remove badge overlapping
 * the top-left corner, the duration inside the lower half, a hint line, and a
 * single centred Done pill at 74 × 45. **There is no Cancel** — a drag applies
 * as it happens and Done merely leaves.
 *
 * That is only safe because the drag is transactional underneath. See
 * {@link createReorderSession}: the project really does reorder as the finger
 * moves, a completed drop is one undo entry, and an interrupted drag restores
 * the order it started from. Opening and closing this sheet touch no history at
 * all, which is what lets Done be the only control.
 *
 * `@pictor/video-core` remains able to roll back, and the session is exported,
 * so a host that wants a Cancel or an in-track drag can build one. This
 * component is the measured default, not the only arrangement.
 *
 * @experimental
 */

/** @experimental */
export interface VideoReorderSheetProps {
  /** Leave the sheet. Must not record history — closing is not an edit. */
  onDone: () => void
  theme?: TimelineTheme
  style?: StyleProp<ViewStyle>
  cardWidth?: number
  cardHeight?: number
  cardGap?: number
  /** Replace a card, keeping its position, drag and remove behaviour. */
  renderCard?: (state: {
    clip: VideoClip
    index: number
    dragging: boolean
  }) => ReactNode
  /** Replace the hint line. */
  hint?: ReactNode
  /** Replace the confirm control. */
  renderDone?: (onDone: () => void) => ReactNode
}

/** Measured on the reference. @experimental */
export const REORDER_CARD = { width: 56, height: 99, gap: 14, badge: 24 }

/** @experimental */
export function VideoReorderSheet(props: VideoReorderSheetProps) {
  const theme = resolveTheme(props.theme)
  const store = useVideoStore()
  const project = useVideoProject()
  const editor = useVideoEditor()

  const cardWidth = props.cardWidth ?? REORDER_CARD.width
  const cardHeight = props.cardHeight ?? REORDER_CARD.height
  const cardGap = props.cardGap ?? REORDER_CARD.gap

  const session = useMemo(() => createReorderSession(store), [store])
  const dragging = useRef<string | null>(null)

  /**
   * An unmount mid-drag restores the order the drag started from.
   *
   * Without this the project keeps a rearrangement nobody completed — and worse,
   * a batch stays open, so the next unrelated edit joins it and undo walks back
   * two things at once.
   */
  useEffect(
    () => () => {
      session.cancel()
    },
    [session],
  )

  const pitch = cardWidth + cardGap

  /** Which slot a horizontal offset corresponds to. */
  const slotFor = (dx: number, from: number) =>
    Math.max(0, Math.min(project.clips.length - 1, from + Math.round(dx / pitch)))

  return (
    <View style={[styles.root, { backgroundColor: theme.background }, props.style]}>
      <View style={[styles.row, { gap: cardGap }]}>
        {project.clips.map((clip, index) => (
          <View key={clip.id}>
            {props.renderCard ? (
              props.renderCard({ clip, index, dragging: dragging.current === clip.id })
            ) : (
              <Pressable
                onPressIn={() => {
                  dragging.current = clip.id
                  session.begin(clip.id)
                }}
                onPressOut={() => {
                  dragging.current = null
                  session.commit()
                }}
                onTouchMove={(event) => {
                  if (dragging.current !== clip.id) return
                  // Live: the project follows the finger, so the cards and the
                  // preview never disagree about the order.
                  session.moveTo(slotFor(event.nativeEvent.locationX - cardWidth / 2, index))
                }}
                style={[
                  styles.card,
                  {
                    width: cardWidth,
                    height: cardHeight,
                    backgroundColor: theme.clip,
                    borderColor:
                      dragging.current === clip.id ? theme.clipSelected : 'transparent',
                  },
                ]}
              >
                <Text style={[styles.duration, { color: theme.text }]} numberOfLines={1}>
                  {formatMicros(clipDuration(clip))}
                </Text>
                <Pressable
                  onPress={() => editor.remove(clip.id)}
                  style={[
                    styles.badge,
                    {
                      width: REORDER_CARD.badge,
                      height: REORDER_CARD.badge,
                      backgroundColor: theme.background,
                    },
                  ]}
                >
                  <View style={[styles.minus, { backgroundColor: theme.text }]} />
                </Pressable>
              </Pressable>
            )}
          </View>
        ))}
      </View>

      {props.hint ?? (
        <Text style={[styles.hint, { color: theme.text }]}>Drag to reorder</Text>
      )}

      {props.renderDone ? (
        props.renderDone(props.onDone)
      ) : (
        <Pressable onPress={props.onDone} style={[styles.done, { backgroundColor: theme.playhead }]}>
          <Text style={[styles.doneLabel, { color: theme.background }]}>Done</Text>
        </Pressable>
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1, alignItems: 'center', justifyContent: 'flex-start' },
  row: { flexDirection: 'row', alignItems: 'center', marginTop: 24 },
  card: { borderRadius: 8, borderWidth: 2, justifyContent: 'flex-end', alignItems: 'center' },
  duration: { fontSize: 11, marginBottom: 6 },
  badge: {
    position: 'absolute',
    top: -8,
    left: -8,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  minus: { width: 10, height: 2, borderRadius: 1 },
  hint: { fontSize: 13, marginTop: 40 },
  done: {
    marginTop: 40,
    width: 74,
    height: 45,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  doneLabel: { fontSize: 15, fontWeight: '600' },
})
