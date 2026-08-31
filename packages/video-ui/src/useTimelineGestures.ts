import {
  centeredClipRect,
  centeredScrollPx,
  clampMicros,
  panToTime,
  projectDuration,
  trimTo,
  useVideoEditor,
  useVideoProject,
  useVideoSelection,
  useVideoStore,
  type ClipPlacement,
  type Micros,
  type TimelineViewport,
  type VideoClip,
} from '@pictor/video-core'
import { useCallback, useEffect, useMemo, useRef } from 'react'
import { TRIM_HANDLE_WIDTH } from './VideoCenteredTimeline'

/**
 * What a finger on the centred timeline means.
 *
 * Two gestures share one track, and the measurements say exactly how they
 * differ:
 *
 * | | scrub | trim |
 * | --- | --- | --- |
 * | Starts on | the track | a selected clip's handle |
 * | Moves | the track, time inversely | the dragged edge only |
 * | Readout | position, ordinary colour | clip length, accent colour |
 * | Neighbours | — | untouched until commit |
 * | History | none | one entry per drag |
 *
 * The pair is decided at touch-down and never re-decided, because a gesture that
 * changes meaning halfway is one that does the wrong thing to whichever
 * interpretation the user had in mind.
 *
 * **Scrubbing pauses playback and does not resume.** Measured: the transport
 * showed pause while playing, and play after the scrub. Resuming would fight
 * someone who is scrubbing precisely in order to look at a frame.
 *
 * **A trim is one transaction**, opened at touch-down and closed on release,
 * cancelled if the gesture is interrupted or the component unmounts. Undo on the
 * device reversed a whole drag in one tap rather than stepping through it.
 *
 * @experimental
 */

/** @experimental */
export interface TimelineGestureOptions {
  /** Track width, for the viewport. */
  widthPx: number
  pxPerSecond: number
  playheadUs: Micros
  /**
   * Read the live playhead at touch-down, when it is not React's to know.
   *
   * With a UI-thread playhead the store's value is whatever it was when
   * playback started, so a scrub beginning from `playheadUs` would jump back to
   * there on the first finger sample. This returns where the playhead actually
   * is. See `useAnimatedPlayhead`.
   */
  readPlayheadUs?: () => Micros
  /** Seek, so a host can drive its player. Called for scrubs and after a trim. */
  onSeek?: (timeUs: Micros) => void
  /** Called once when a scrub begins, so a host can pause. */
  onScrubStart?: () => void
}

/** What a gesture is currently doing. @experimental */
export type TimelineGestureMode = 'idle' | 'scrub' | 'trim'

/** @experimental */
export interface TimelineGestures {
  readonly mode: TimelineGestureMode
  /** Touch-down at a viewport x. Decides which gesture this is. */
  begin(x: number): TimelineGestureMode
  /** Finger moved to a viewport x. */
  move(x: number): void
  /** Finger lifted. Commits a trim; a scrub has nothing to commit. */
  end(): void
  /** Interrupted — a second pointer, a cancel, an unmount. */
  cancel(): void
}

/** @experimental */
export function useTimelineGestures(options: TimelineGestureOptions): TimelineGestures {
  const store = useVideoStore()
  const project = useVideoProject()
  const editor = useVideoEditor()
  const [selection] = useVideoSelection()

  const durationUs = useMemo(() => projectDuration(project), [project])

  const view: TimelineViewport = useMemo(() => {
    const base = { pxPerSecond: options.pxPerSecond, widthPx: options.widthPx, scrollPx: 0 }
    return { ...base, scrollPx: centeredScrollPx(options.playheadUs, base) }
  }, [options.pxPerSecond, options.widthPx, options.playheadUs])

  /**
   * The viewport as it is at this instant, for hit-testing.
   *
   * `view` is memoised on React's playhead, which a UI-thread playhead leaves
   * behind during playback. Trim handles are hit-tested against where they are
   * drawn, so the scroll has to come from the same place the track's transform
   * does — otherwise a handle that looks under the finger is 200 px away.
   */
  const liveView = useCallback((): TimelineViewport => {
    const base = { pxPerSecond: options.pxPerSecond, widthPx: options.widthPx, scrollPx: 0 }
    const now = options.readPlayheadUs?.() ?? options.playheadUs
    return { ...base, scrollPx: centeredScrollPx(now, base) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [options.pxPerSecond, options.widthPx, options.playheadUs, options.readPlayheadUs])

  const viewRef = useRef(view)
  viewRef.current = view

  const mode = useRef<TimelineGestureMode>('idle')
  const startX = useRef(0)
  const startTime = useRef(0)
  /** The clip as it was at touch-down. Every update measures from this. */
  const trimOrigin = useRef<{ clip: VideoClip; edge: 'start' | 'end' } | null>(null)
  const batchOpen = useRef(false)

  const placements = useRef<ClipPlacement[]>([])
  placements.current = useMemo(() => {
    // Local import avoided: layout is already computed by the component, but the
    // gesture needs it at touch-down and must not depend on render timing.
    const out: ClipPlacement[] = []
    let cursor = 0
    project.clips.forEach((clip, index) => {
      const span = Math.max(0, Math.round((clip.sourceOut - clip.sourceIn) / (clip.speed > 0 ? clip.speed : 1)))
      out.push({ clip, index, start: cursor, end: cursor + span })
      cursor += span
    })
    return out
  }, [project])

  const closeBatch = useCallback(
    (cancelled: boolean) => {
      if (!batchOpen.current) return
      batchOpen.current = false
      store.dispatch({ type: cancelled ? 'history/cancelBatch' : 'history/endBatch' })
    },
    [store],
  )

  // An unmount mid-gesture must not leave a batch open: the next unrelated edit
  // would join it and one undo would walk back two things.
  useEffect(() => () => closeBatch(true), [closeBatch])

  /** Which handle, if any, a touch-down landed on. */
  const handleAt = useCallback(
    (x: number): { placement: ClipPlacement; edge: 'start' | 'end' } | null => {
      const view = liveView()
      for (const placement of placements.current) {
        if (!selection.includes(placement.clip.id)) continue
        const rect = centeredClipRect(placement, view)
        if (x >= rect.x - TRIM_HANDLE_WIDTH && x < rect.x) {
          return { placement, edge: 'start' }
        }
        if (x >= rect.x + rect.width && x < rect.x + rect.width + TRIM_HANDLE_WIDTH) {
          return { placement, edge: 'end' }
        }
      }
      return null
    },
    [selection, liveView],
  )

  return {
    get mode() {
      return mode.current
    },

    begin(x) {
      startX.current = x
      startTime.current = options.readPlayheadUs?.() ?? options.playheadUs

      const handle = handleAt(x)
      if (handle) {
        mode.current = 'trim'
        trimOrigin.current = { clip: handle.placement.clip, edge: handle.edge }
        batchOpen.current = true
        store.dispatch({ type: 'history/beginBatch' })
        return 'trim'
      }

      mode.current = 'scrub'
      // Measured: touching the track pauses, and release does not resume.
      options.onScrubStart?.()
      return 'scrub'
    },

    move(x) {
      if (mode.current === 'scrub') {
        // Inverted: dragging the track right moves time back. Measured 0:16 to
        // 0:12 over 340 px to the right.
        const next = panToTime(
          startTime.current,
          x - startX.current,
          viewRef.current,
          durationUs,
        )
        store.seek(next)
        options.onSeek?.(next)
        return
      }

      if (mode.current === 'trim' && trimOrigin.current) {
        const { clip, edge } = trimOrigin.current
        const speed = clip.speed > 0 ? clip.speed : 1
        // Measured from the clip as it was at touch-down, never from the clip as
        // it is becoming: applying each frame to the previous result makes the
        // handle creep away from the finger.
        const deltaUs = Math.round(((x - startX.current) / viewRef.current.pxPerSecond) * 1_000_000 * speed)
        const sourceTime =
          edge === 'start' ? clip.sourceIn + deltaUs : clip.sourceOut + deltaUs
        editor.trim(clip.id, trimTo(clip, edge === 'start' ? 'left' : 'right', sourceTime))
      }
    },

    end() {
      if (mode.current === 'trim' && trimOrigin.current) {
        const { clip, edge } = trimOrigin.current
        closeBatch(false)
        // Measured: on release the edited edge is scrolled to the playhead.
        // Under a centred playhead that is not decoration — the edited edge is
        // the frame that should be showing.
        const placement = placements.current.find((p) => p.clip.id === clip.id)
        if (placement) {
          const edgeTime = edge === 'start' ? placement.start : placement.end
          const target = clampMicros(edgeTime, 0, projectDuration(store.getState().project))
          store.seek(target)
          options.onSeek?.(target)
        }
      }
      trimOrigin.current = null
      mode.current = 'idle'
    },

    cancel() {
      closeBatch(true)
      trimOrigin.current = null
      mode.current = 'idle'
    },
  }
}
