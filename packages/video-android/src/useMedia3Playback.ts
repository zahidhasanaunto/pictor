import {
  playlistOf,
  projectTimeToWindow,
  windowToProjectTime,
  type PlaylistItem,
  type VideoProject,
} from '@pictor/video-core'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Media3, type Media3State } from './media3'

/**
 * Keep a Media3 playlist in step with a project, and the playhead with playback.
 *
 * Two directions, deliberately separated:
 *
 * - **Project → player.** When the clips, their order or their trims change,
 *   the playlist is replaced. The current *project time* is preserved across
 *   that, not the window index — deleting the second of four clips must not
 *   leave the playhead in whatever the second window now happens to be.
 * - **Player → playhead.** While playing, the player's position is polled at a
 *   readable rate and mapped back to project time. This is a **throttled
 *   semantic update**, not a per-frame one: the picture is composed on the UI
 *   runtime from the external texture and never waits for React.
 *
 * The playlist is only replaced when it genuinely differs. A trim drag
 * dispatches a command per finger sample, and rebuilding the playlist on each
 * would restart decoding many times a second.
 *
 * @experimental
 */

/** @experimental */
export interface UseMedia3PlaybackOptions {
  project: VideoProject
  /** Timeline time the host wants shown. */
  playheadUs: number
  /** Called with the project time as playback advances. Throttled. */
  onPositionUs?: (timeUs: number) => void
  /** How often to poll the player, in milliseconds. */
  pollMs?: number
  enabled?: boolean
}

/** @experimental */
export interface Media3Playback {
  playing: boolean
  play(): void
  pause(): void
  setRate(rate: number): void
  /** Seek in project time. Mapped to the player's own coordinates. */
  seek(timeUs: number): void
  state: Media3State | null
  /** The windows currently loaded, for diagnostics and gates. */
  items: readonly PlaylistItem[]
}

const DEFAULT_POLL_MS = 100

/** @experimental */
export function useMedia3Playback(options: UseMedia3PlaybackOptions): Media3Playback {
  const { project, playheadUs, enabled = true } = options
  const pollMs = options.pollMs ?? DEFAULT_POLL_MS
  const [state, setState] = useState<Media3State | null>(null)
  const [playing, setPlaying] = useState(false)

  const items = useMemo(() => playlistOf(project), [project])

  /**
   * A stable description of the playlist.
   *
   * Compared as a string rather than by reference: every edit produces a new
   * project object, but most edits — a selection, a playhead move, an opacity
   * change — do not change what the player should be playing.
   */
  const signature = useMemo(
    () =>
      items
        .map((i) => `${JSON.stringify(i.source)}|${i.startUs}|${i.endUs}|${i.speed}|${i.muted}`)
        .join(';'),
    [items],
  )

  const lastSignature = useRef<string | null>(null)
  const playheadRef = useRef(playheadUs)
  playheadRef.current = playheadUs
  const itemsRef = useRef(items)
  itemsRef.current = items

  useEffect(() => {
    if (!enabled) return
    if (lastSignature.current === signature) return
    lastSignature.current = signature
    if (items.length === 0) {
      Media3.setPlaylist([])
      return
    }
    // Preserve project time, not window index. The window that held the
    // playhead may not be the same window — or may not exist — after the edit.
    const start = projectTimeToWindow(items, playheadRef.current) ?? {
      windowIndex: 0,
      positionUs: 0,
    }
    Media3.setPlaylist(items, start)
  }, [signature, items, enabled])

  useEffect(() => {
    if (!enabled) return
    const id = setInterval(() => {
      const snapshot = Media3.state()
      setState(snapshot)
      setPlaying(snapshot.playing)
      if (!snapshot.playing) return
      const projectUs = windowToProjectTime(
        itemsRef.current,
        snapshot.windowIndex,
        snapshot.windowPositionUs,
      )
      if (projectUs !== null) options.onPositionUs?.(projectUs)
    }, pollMs)
    return () => clearInterval(id)
    // `onPositionUs` is read through the closure on each tick; depending on it
    // would restart the interval whenever the host re-created the callback.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, pollMs])

  const seek = useCallback((timeUs: number) => {
    const target = projectTimeToWindow(itemsRef.current, timeUs)
    if (!target) return
    Media3.seekToWindow(target.windowIndex, target.positionUs)
  }, [])

  return {
    playing,
    play: useCallback(() => {
      Media3.play()
      setPlaying(true)
    }, []),
    pause: useCallback(() => {
      Media3.pause()
      setPlaying(false)
    }, []),
    setRate: useCallback((rate: number) => Media3.setRate(rate), []),
    seek,
    state,
    items,
  }
}
