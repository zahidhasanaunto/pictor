import {
  clipDuration,
  formatMicros,
  useVideoEditor,
  useVideoProject,
  useVideoStore,
  type ThumbnailProvider,
  type VideoClip,
} from '@pictor-sdk/video-core'
import React, { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  Image,
  Pressable,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native'
import { resolveTheme, type TimelineTheme } from './components'
import { createReorderDrag } from './reorderDrag'
import { canonicalRowX, cardUnderRowX, type ReorderRowMetrics } from './reorderGeometry'
import { createReorderSession } from './reorderSession'
import { useThumbnails } from './useThumbnails'
import { SCRIM, TYPE } from './tokens'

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
 * `@pictor-sdk/video-core` remains able to roll back, and the session is exported,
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
  /**
   * Decodes the card thumbnails. Injected, exactly as the track's is.
   *
   * Optional: without one the cards fall back to a flat fill, which is what
   * every card looked like before this existed. A package with no native code
   * cannot make its own frames, and must not crash for want of them.
   */
  provider?: ThumbnailProvider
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
export interface VideoReorderCardProps {
  clip: VideoClip
  width: number
  height: number
  theme: TimelineTheme
  /** Whether this card is the one under the finger. */
  dragging: boolean
  provider?: ThumbnailProvider
  onRemove?: () => void
}

/**
 * One clip, as a uniform 9:16 card with its own frame in it.
 *
 * The cards were flat rectangles until now — correct geometry, no imagery — and
 * on a six-clip timeline that makes them interchangeable: the duration label is
 * the only thing distinguishing one from another, and two clips of the same
 * length are then genuinely indistinguishable. Reordering by dragging
 * identical grey boxes is a memory test.
 *
 * **One frame, not a strip.** The card is 56 dp wide; a strip of tiles inside it
 * would be a row of 56 px-tall slivers that read as noise. The reference shows a
 * single poster frame, and one decode per card also keeps the modal's cost
 * proportional to the clip count rather than to its own width.
 *
 * The frame is the clip's **trimmed in-point**, not the source's first frame, so
 * a clip trimmed past a black leader shows what it will actually play.
 *
 * @experimental
 */
export function VideoReorderCard(props: VideoReorderCardProps) {
  const { clip, width, height, theme, dragging } = props

  // One tile spanning the whole trimmed window: `thumbnailTimes` then yields the
  // in-point alone, which is the poster frame.
  const windowUs = Math.max(1, clip.sourceOut - clip.sourceIn)
  const { times, images } = useThumbnails({
    provider: props.provider,
    source: clip.source,
    startUs: clip.sourceIn,
    endUs: clip.sourceOut,
    everyUs: windowUs,
    widthPx: Math.max(1, Math.round(width * 3)),
  })

  const first = times[0]
  const image = first === undefined ? undefined : images[first]

  return (
    <View
      style={[
        styles.card,
        {
          width,
          height,
          backgroundColor: theme.clip,
          borderColor: dragging ? theme.clipSelected : 'transparent',
        },
      ]}
    >
      {typeof image === 'string' ? (
        <Image source={{ uri: image }} style={styles.thumbnail} resizeMode="cover" />
      ) : null}
      {/* Over the image, so a bright frame cannot swallow the label. */}
      <View style={styles.scrim} />
      <Text style={[styles.duration, { color: theme.text }]} numberOfLines={1}>
        {formatMicros(clipDuration(clip))}
      </Text>
      {props.onRemove ? (
        <Pressable
          onPress={props.onRemove}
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
      ) : null}
    </View>
  )
}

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

  /**
   * The row's left edge in window coordinates.
   *
   * The row is what stays still while the cards move through it, so it is the
   * only sound thing to measure against. Seeded on layout and refreshed at
   * pick-up, because a sheet that has been scrolled or rotated between mount and
   * touch would otherwise anchor to a stale edge.
   */
  const rowRef = useRef<View>(null)
  const rowOriginX = useRef(0)
  const measureRow = useCallback(() => {
    rowRef.current?.measureInWindow((x) => {
      rowOriginX.current = x
    })
  }, [])

  /**
   * Which card is being dragged, for painting only.
   *
   * This was a ref, which never repainted — the highlighted border simply never
   * appeared, because mutating a ref does not render. It is state now, but state
   * the controller changes exactly twice per drag: once on pick-up and once on
   * release. The per-move reordering goes through the store, so the drag's own
   * visual state costs no additional render while the finger is down.
   */
  const [draggingId, setDraggingId] = useState<string | null>(null)

  const drag = useMemo(
    () => createReorderDrag(session, setDraggingId),
    [session],
  )

  /**
   * An unmount mid-drag restores the order the drag started from.
   *
   * Without this the project keeps a rearrangement nobody completed — and worse,
   * a batch stays open, so the next unrelated edit joins it and undo walks back
   * two things at once.
   */
  useEffect(() => () => drag.cancel(), [drag])

  const metrics: ReorderRowMetrics = { cardWidth, cardGap, count: project.clips.length }
  const rowX = (pageX: number) => canonicalRowX(pageX, rowOriginX.current)

  return (
    <View style={[styles.root, { backgroundColor: theme.background }, props.style]}>
      <View
        ref={rowRef}
        onLayout={measureRow}
        // The row owns the whole gesture — start, move and end.
        //
        // The cards used to, through `Pressable`, and it cost two device rounds.
        // `Pressable` ends a press as soon as the finger leaves its press rect,
        // which during a drag is almost at once: `onPressOut` fired, the drag
        // committed, and every drag advanced exactly **one** slot however far
        // the finger travelled — two pitches and three both produced one.
        // Direction was right and distance was ignored, which reads like a
        // sensitivity problem rather than a lifecycle one.
        //
        // A press lifecycle is the wrong shape for a drag. The row is the thing
        // that holds still and sees the gesture end to end, so it begins the
        // drag (working out which card from the same geometry), follows it, and
        // ends it. Nothing here needs to know where the cards moved to.
        onTouchStart={(event) => {
          const x = rowX(event.nativeEvent.pageX)
          const index = cardUnderRowX(x, metrics)
          if (index === null) return
          const clip = project.clips[index]
          if (clip === undefined) return
          drag.begin(clip.id, index, x, metrics)
        }}
        onTouchMove={(event) => {
          const held = drag.draggingId
          if (held === null) return
          drag.move(held, rowX(event.nativeEvent.pageX), metrics)
        }}
        onTouchEnd={() => drag.end()}
        // A cancelled touch is an interruption, not a drop: restore rather than
        // commit a rearrangement the finger never finished.
        onTouchCancel={() => drag.cancel()}
        style={[styles.row, { gap: cardGap }]}
      >
        {project.clips.map((clip, index) => (
          <View key={clip.id}>
            {props.renderCard ? (
              props.renderCard({ clip, index, dragging: draggingId === clip.id })
            ) : (
              // No press lifecycle of its own: the row owns the gesture, and a
              // card that handled its own press is what ended every drag after
              // a single slot.
              <VideoReorderCard
                clip={clip}
                width={cardWidth}
                height={cardHeight}
                theme={theme}
                dragging={draggingId === clip.id}
                provider={props.provider}
                onRemove={() => editor.remove(clip.id)}
              />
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
  card: {
    borderRadius: 8,
    borderWidth: 2,
    justifyContent: 'flex-end',
    alignItems: 'center',
    // Clips the thumbnail to the rounded corners; without it the image paints
    // square corners over the radius and the card reads as a plain rectangle.
    overflow: 'hidden',
  },
  thumbnail: { ...StyleSheet.absoluteFillObject },
  /**
   * A dark wash under the label.
   *
   * The duration sits on whatever the poster frame happens to be, and white
   * text on a bright frame is unreadable. A wash over the lower third is what
   * the reference does and is cheaper than a text shadow.
   */
  scrim: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: '40%',
    backgroundColor: SCRIM,
  },
  duration: { ...TYPE.badge, marginBottom: 6 },
  /**
   * Inset, not hanging off the corner.
   *
   * The reference puts the card at 144,632 and the badge at 148,637 — so the
   * badge is **inside** the card by 4 × 5 dp, overlapping its corner rather than
   * escaping it. This was `-8, -8`, which the thumbnail's `overflow: hidden`
   * then clipped into a quarter-circle: a wrong offset that only became visible
   * once there was something to clip against.
   */
  badge: {
    position: 'absolute',
    top: 5,
    left: 4,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  minus: { width: 10, height: 2, borderRadius: 1 },
  hint: { ...TYPE.utility, marginTop: 40 },
  done: {
    marginTop: 40,
    width: 74,
    height: 45,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  doneLabel: { ...TYPE.action },
})
