import {
  playIntent,
  playableDuration,
  playlistOf,
  projectDuration,
  projectTimeToWindow,
  windowToProjectTime,
  type PlayIntent,
  type PlaylistItem,
  type UnsupportedSource,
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
  /**
   * Start or resume playback, replaying from zero when there is nothing left.
   *
   * Returns what it decided, so a host can show it or count it. See
   * `playIntent` in `@pictor/video-core` for why the end is a special case.
   */
  play(): PlayIntent
  pause(): void
  setRate(rate: number): void
  /** Seek in project time. Mapped to the player's own coordinates. */
  seek(timeUs: number): void
  state: Media3State | null
  /** The windows currently loaded, for diagnostics and gates. */
  items: readonly PlaylistItem[]
  /**
   * Clips the player cannot open. Non-empty means playback is **not** loaded.
   *
   * Surfaced rather than swallowed: the alternative is an editor that plays a
   * shorter timeline than it draws, which reads as a synchronisation bug.
   */
  unsupported: readonly UnsupportedSource[]
  /**
   * How far the timeline and the player disagree, in microseconds. Zero when
   * everything is playable, and asserted by the device gates.
   */
  divergenceUs: number
  /**
   * The player's position in project time, read now, without rendering.
   *
   * For a host driving a UI-thread playhead: it samples this a few times a
   * second and advances between samples itself. Returns `null` when the player
   * has no position to give — before a playlist is loaded, or after release.
   */
  positionUs(): number | null
  /**
   * The rate actually in force: clip speed and preview rate, composed and
   * clamped by the adapter. A host showing a rate should show this one.
   */
  effectiveRate: number
}

const DEFAULT_POLL_MS = 100

/** @experimental */
export function useMedia3Playback(options: UseMedia3PlaybackOptions): Media3Playback {
  const { project, playheadUs, enabled = true } = options
  const pollMs = options.pollMs ?? DEFAULT_POLL_MS
  const [state, setState] = useState<Media3State | null>(null)
  const [playing, setPlaying] = useState(false)

  const playlist = useMemo(() => playlistOf(project), [project])
  const items = playlist.items
  const divergenceUs = useMemo(
    () => projectDuration(project) - playableDuration(playlist),
    [project, playlist],
  )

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
        .join(';') +
      // Unsupported clips belong in the signature even though they are not
      // windows. Adding a photo between two videos leaves the video windows
      // identical, so a signature built from items alone would not change and
      // the player would keep playing a timeline that had grown underneath it —
      // the exact divergence this is all meant to prevent.
      `!${playlist.unsupported.map((u) => `${u.clipId}:${u.reason}`).join(',')}`,
    [items, playlist.unsupported],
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
    if (playlist.unsupported.length > 0) {
      // Deliberately not loaded. The host is told why through `unsupported`,
      // and the timeline keeps drawing — what it must not do is play something
      // shorter than what it shows and call that working.
      Media3.setPlaylist({ items: [], unsupported: [] })
      return
    }
    if (items.length === 0) {
      Media3.setPlaylist({ items: [], unsupported: [] })
      return
    }
    // Preserve project time, not window index. The window that held the
    // playhead may not be the same window — or may not exist — after the edit.
    const start = projectTimeToWindow(items, playheadRef.current) ?? {
      windowIndex: 0,
      positionUs: 0,
    }
    Media3.setPlaylist(playlist, start)
  }, [signature, items, playlist, enabled])

  const lastMeaning = useRef('')

  useEffect(() => {
    if (!enabled) return
    const id = setInterval(() => {
      const snapshot = Media3.state()
      // Position is not part of this. Replacing the state object on every tick
      // re-renders the whole editor ten times a second to move a line, which is
      // both wasteful and — because it lands at ten hertz — visibly steppy. The
      // meaning of the state changes far less often than its numbers do, so
      // only a change in meaning is worth a render, and a host that wants the
      // position drives it from `positionUs()` on the UI thread.
      const meaning = [
        snapshot.playing,
        snapshot.ready,
        snapshot.buffering,
        snapshot.ended,
        snapshot.released,
        snapshot.width,
        snapshot.height,
        snapshot.windowIndex,
        snapshot.windowCount,
        snapshot.errorCount,
        snapshot.errorMessage,
        snapshot.rateConstrained,
      ].join('|')
      if (meaning !== lastMeaning.current) {
        lastMeaning.current = meaning
        setState(snapshot)
        setPlaying(snapshot.playing)
      }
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

  const positionUs = useCallback((): number | null => {
    const snapshot = Media3.state()
    if (snapshot.released || itemsRef.current.length === 0) return null
    return windowToProjectTime(
      itemsRef.current,
      snapshot.windowIndex,
      snapshot.windowPositionUs,
    )
  }, [])

  const durationUsRef = useRef(0)
  durationUsRef.current = projectDuration(project)

  /**
   * Play, replaying from the start if there is nothing left to play.
   *
   * The decision is `playIntent` in `@pictor/video-core`, not an `if` here: it
   * is the same question a host's own transport has to answer, and two answers
   * would eventually disagree. Read fresh from the player rather than from
   * `state`, which only re-renders on a change of meaning and can be a poll
   * behind at the moment of the press.
   */
  const play = useCallback(() => {
    const snapshot = Media3.state()
    const intent = playIntent({
      positionUs:
        windowToProjectTime(
          itemsRef.current,
          snapshot.windowIndex,
          snapshot.windowPositionUs,
        ) ?? 0,
      durationUs: durationUsRef.current,
      playbackState: snapshot.playbackState,
      ended: snapshot.ended,
    })
    if (intent.seekToUs !== null) {
      const target = projectTimeToWindow(itemsRef.current, intent.seekToUs)
      if (target) Media3.seekToWindow(target.windowIndex, target.positionUs)
    }
    if (!intent.play) return intent
    Media3.play()
    setPlaying(true)
    return intent
  }, [])

  return {
    playing,
    play,
    positionUs,
    effectiveRate: state?.effectiveRate ?? 1,
    pause: useCallback(() => {
      Media3.pause()
      setPlaying(false)
    }, []),
    setRate: useCallback((rate: number) => Media3.setRate(rate), []),
    seek,
    state,
    items,
    unsupported: playlist.unsupported,
    divergenceUs,
  }
}
