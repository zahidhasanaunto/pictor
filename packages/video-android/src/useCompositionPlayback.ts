import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AppState } from 'react-native'
import {
  playIntent,
  playlistOf,
  projectDuration,
  type PlayIntent,
  type UnsupportedSource,
  type VideoProject,
} from '@pictor-sdk/video-core'
import {
  compositionSpikeSpec,
  type CompositionSpikeState,
  spikePause,
  spikePlay,
  spikeRelease,
  spikeSeek,
  spikeStart,
  spikeState,
} from './compositionSpike'
import { createPlaybackLifecycle, type PlaybackLifecycle } from './playbackLifecycle'
import type { Media3Playback } from './useMedia3Playback'

/**
 * The preview, on one clock.
 *
 * ## What this replaces
 *
 * Two players kept in step: a video player and a separate player for the
 * prepared audio mix, with a drift check correcting between them. That
 * architecture was measured to its limit and could not hold synchronisation
 * across a clip seam — the correction is a seek, a seek costs a decode, and a
 * decode at the moment of a seam is what the correction was trying to cover.
 *
 * A `CompositionPlayer` has one clock, one playback thread and one audio graph.
 * The prepared mix becomes an audio-only sequence beside the video sequence, so
 * the two cannot drift: there is nothing to drift against.
 *
 * ## What it does not fix
 *
 * The clip seam still costs a picture. Media3 tears down the video decoder at
 * an item boundary and builds another, and for 119 to 168 ms nothing reaches
 * the renderer while the clock runs on — the audio is continuous and the
 * picture holds. That behaviour was watched on a device and accepted for v1;
 * see `docs/research/preview-acceptance.md` for what was accepted and what was
 * explicitly not.
 *
 * ## Why the same contract
 *
 * It returns {@link Media3Playback}, unchanged. The editor, the transport and
 * the gates were all written against it, and swapping the engine underneath is
 * a smaller and more reviewable change than rewriting every caller to a shape
 * that would end up equivalent.
 *
 * @experimental
 */
export interface UseCompositionPlaybackOptions {
  project: VideoProject
  /** Timeline time the host wants shown. */
  playheadUs: number
  /**
   * The prepared audio program, from `usePreviewAudio`.
   *
   * Null while it is being prepared, after it has failed, and — legitimately —
   * when the document has no audio at all.
   *
   * Those are different situations and the hook has to tell them apart. A
   * document *with* audio waits: building the composition without its sound
   * would play a silent preview and gain the music a second later, which is two
   * timelines to anyone watching. A document *without* audio has nothing to
   * wait for, and refusing to build would leave the picture dead.
   */
  mix: { uri: string; durationUs: number } | null
  /** Turns a document source into something the player can open. */
  resolveSource: (source: { kind: string; uri?: string }) => string | null
  /** @see UseMedia3PlaybackOptions.surfaceGeneration */
  surfaceGeneration?: number
  enabled?: boolean
}

/** How often the composition's state is read, in milliseconds. */
const POLL_MS = 100

/**
 * What a composition knows about itself.
 *
 * Deliberately not `Media3State`. That type is the shape the video player's
 * native state comes back in — forty fields about queue depth, anchors, native
 * heap and window indices — and a composition has none of them. Synthesising
 * one would be inventing forty numbers to satisfy a type, and a reader would
 * have no way to tell the invented ones from the measured ones.
 *
 * @experimental
 */
export interface CompositionPlaybackState {
  playing: boolean
  ready: boolean
  buffering: boolean
  ended: boolean
  released: boolean
  /** Project time, which for a single composition is the only time there is. */
  positionUs: number
  durationUs: number
  /** The presentation size, or 0 while nothing has been measured. */
  width: number
  height: number
  error: string | null
  /**
   * Why the transport refused to start, or null.
   *
   * Playback is released on a frame that shows the position asked for, and if
   * no such frame arrives the hold times out and the transport stays stopped
   * rather than starting on an unverified picture. That used to be invisible:
   * the control stayed enabled, the press was accepted, and nothing happened,
   * with no way for a host to tell that apart from a person who had not pressed
   * it yet. Pressing play again clears it and tries afresh.
   *
   * @experimental
   */
  readinessFailure: string | null
}

function composedState(snapshot: CompositionSpikeState): CompositionPlaybackState {
  const playbackState = snapshot.playbackState ?? 1
  return {
    playing: snapshot.playing === true,
    ready: playbackState === 3,
    buffering: playbackState === 2,
    ended: playbackState === 4,
    // `released` counts releases; a positive count with nothing attached is the
    // released state this means.
    released: snapshot.attached !== true && (snapshot.released ?? 0) > 0,
    positionUs: snapshot.positionUs ?? 0,
    durationUs: snapshot.durationUs ?? 0,
    /*
      Zero, and honestly so.

      A composition renders into the presentation surface at the size the host
      gave it; it does not report a decoded size the way the video player did.
      The host already knows the size it asked for, and a fabricated number here
      would be worse than none.
    */
    width: 0,
    height: 0,
    error: snapshot.error ?? null,
    readinessFailure: snapshot.readinessFailure ?? null,
  }
}

/** @experimental */
export type CompositionPlayback = Omit<Media3Playback, 'state'> & {
  state: CompositionPlaybackState | null
}

/** @experimental */
export function useCompositionPlayback(
  options: UseCompositionPlaybackOptions,
): CompositionPlayback {
  const { project, mix, enabled = true } = options
  const surfaceGeneration = options.surfaceGeneration ?? 0
  const resolveSource = useRef(options.resolveSource)
  resolveSource.current = options.resolveSource

  const [state, setState] = useState<CompositionPlaybackState | null>(null)
  const [playing, setPlaying] = useState(false)
  const playheadRef = useRef(options.playheadUs)
  playheadRef.current = options.playheadUs

  const playlist = useMemo(() => playlistOf(project), [project])
  const items = playlist.items
  const durationUs = useMemo(() => projectDuration(project), [project])

  /*
    What the composition is made of, as a string.

    Every edit makes a new project object and most of them — a selection, a
    playhead move — change nothing the player should be playing. The mix is part
    of it: a rebuilt mix is a different composition even when the video is
    identical, and starting the old one would play the sound the user just
    changed.
  */
  // A document with audio has a mix to wait for; one without does not.
  const needsMix = project.audio.length > 0
  const signature = useMemo(() => {
    if (needsMix && mix === null) return ''
    const parts = items.map(
      (i) => `${JSON.stringify(i.source)}|${i.startUs}|${i.endUs}|${i.speed}|${i.muted}`,
    )
    const sound = mix === null ? 'silent' : `${mix.uri}:${mix.durationUs}`
    return `${parts.join(';')}#${playlist.unsupported.length}@${sound}`
  }, [items, playlist.unsupported.length, mix, needsMix])

  const [unsupported, setUnsupported] = useState<readonly UnsupportedSource[]>([])
  const lastSeekRef = useRef<Media3Playback['lastSeek']>(null)

  /*
    This screen's ownership, unchanged from the path it replaces.

    The player outlives any screen: leaving the editor while playing left the
    sound running, and backgrounding did the same. One lifecycle per hook
    instance, and a screen mounted later starts from nothing.
  */
  const lifecycleRef = useRef<PlaybackLifecycle | null>(null)
  if (lifecycleRef.current === null) {
    lifecycleRef.current = createPlaybackLifecycle({
      pause: () => void spikePause(),
      release: () => void spikeRelease(),
    })
  }
  const lifecycle = lifecycleRef.current
  const [lifecycleEpoch, setLifecycleEpoch] = useState(lifecycle.epoch)

  const loaded = useRef('')
  useEffect(() => {
    if (!enabled || signature === '') return
    if (surfaceGeneration === 0) return
    if (loaded.current === signature) return
    /*
      An empty URI is a composition with no audio sequence, which the adapter
      builds and plays. It is not a missing mix — that case never reaches here,
      because the signature is empty until one exists.
    */
    const { spec, unsupported: refused } = compositionSpikeSpec(
      project,
      mix ?? { uri: '', durationUs: 0 },
      (s) => resolveSource.current(s),
    )
    setUnsupported(
      refused.map((reason) => ({ clipId: reason.split(':')[0] ?? '', reason }) as UnsupportedSource),
    )
    /*
      A project with nothing in it is a reconciliation too.

      This used to return here, and returning is not nothing: the player is a
      process-wide singleton that goes on playing whatever it last loaded. So
      removing the only clip *while it was playing* left the removed clip
      audible until it reached its own end — measured on a Pixel 7 as roughly
      four more seconds of a six-second clip, three times out of three — with
      the picture already cleared and the clock already reading 0:00.000,
      because those follow the document and only the player does not.

      Pausing is the whole fix. The composition is deliberately **not**
      released: emptying a timeline is usually a step on the way to putting
      something else in it, and `loaded.current` is left alone so that undoing
      the removal reuses the composition already loaded instead of rebuilding
      one that has not changed. Releasing is what `PlaybackLifecycle` does when
      the *screen* goes, which is a different question from what the document
      currently holds.

      Nothing here touches the document. Playback stopping says nothing about
      where the playhead should be.
    */
    if (spec.items.length === 0) {
      spikePause()
      return
    }
    const started = spikeStart(spec) as { ok?: boolean }
    // A refusal is not a load. Recording it as one is what left an editor
    // waiting for an edit the person had already made.
    if (started.ok === true) loaded.current = signature
  }, [enabled, signature, surfaceGeneration, project, mix])

  /*
    Backgrounding pauses; returning re-arms.

    The same wiring `useMedia3Playback` has, and its absence here was the same
    bug `PlaybackLifecycle` was written to fix, reintroduced by a newer playback
    path that never got it. `useVideoSurface` already retires the presentation
    surface when the app leaves, so the picture stopped and the sound carried
    on — measured on a Pixel 7 as a composition still reporting `playing` with
    its position advancing from 1.3 s to 4.4 s across a press of Home.

    Suspend rather than teardown: the picker comes up over the editor as a
    background transition, and rebuilding a player the screen never lost would
    be a stall nobody asked for. The document is not touched either way.
  */
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (next) => {
      if (next === 'active') {
        lifecycle.resume()
        setLifecycleEpoch(lifecycle.epoch)
        return
      }
      lifecycle.suspend('background')
      setLifecycleEpoch(lifecycle.epoch)
      setPlaying(false)
    })
    return () => subscription.remove()
  }, [lifecycle])

  useEffect(() => {
    return () => {
      lifecycle.teardown('unmount')
    }
  }, [lifecycle])

  useEffect(() => {
    if (!enabled) return
    // Captured now and checked on every tick: an interval is not cleared the
    // instant a screen goes, and a poll landing afterwards must not write into
    // one that is no longer there.
    const epoch = lifecycle.epoch
    const id = setInterval(() => {
      if (!lifecycle.accepts(epoch)) return
      const next = composedState(spikeState())
      /*
        Only a change of meaning re-renders.

        Replacing the state object every tick re-renders the editor ten times a
        second to move a line, and at ten hertz the line moves visibly in steps.
        A host that wants the position drives it from `positionUs()`.
      */
      setState((previous: CompositionPlaybackState | null) =>
        previous !== null &&
        previous.playing === next.playing &&
        previous.ready === next.ready &&
        previous.buffering === next.buffering &&
        previous.ended === next.ended &&
        previous.released === next.released &&
        previous.error === next.error
          ? previous
          : next,
      )
      setPlaying(next.playing)
    }, POLL_MS)
    return () => clearInterval(id)
  }, [enabled, lifecycle, lifecycleEpoch])

  const seek = useCallback((timeUs: number) => {
    const at = Math.max(0, Math.round(timeUs))
    lastSeekRef.current = { globalUs: at, windowIndex: 0, localUs: at }
    spikeSeek(at)
  }, [])

  const positionUs = useCallback((): number | null => {
    const snapshot = spikeState()
    if (!snapshot.attached) return null
    const at = snapshot.positionUs
    return typeof at === 'number' ? at : null
  }, [])

  const play = useCallback((): PlayIntent => {
    const snapshot = spikeState()
    const intent = playIntent({
      positionUs: typeof snapshot.positionUs === 'number' ? snapshot.positionUs : 0,
      durationUs,
      playbackState: typeof snapshot.playbackState === 'number' ? snapshot.playbackState : 1,
      ended: snapshot.playbackState === 4,
    })
    if (intent.seekToUs !== null) seek(intent.seekToUs)
    if (!intent.play) return intent
    // Refused once the screen has given the player back: a late press from a
    // control that has not unmounted yet must not start a released player.
    if (lifecycle.released) return intent
    spikePlay()
    setPlaying(true)
    return intent
  }, [durationUs, lifecycle, seek])

  useEffect(() => {
    setLifecycleEpoch(lifecycle.epoch)
  }, [lifecycle, surfaceGeneration])

  return {
    playing,
    play,
    get lastSeek() {
      return lastSeekRef.current
    },
    positionUs,
    effectiveRate: 1,
    pause: useCallback(() => {
      spikePause()
      setPlaying(false)
    }, []),
    /*
      Rate is the document's, not the transport's.

      Clip speed is compiled into the composition and into the mix, and a
      preview-wide rate on top of it would be a second speed nobody asked for.
      The contract keeps the method; this path has nothing to do with it.
    */
    setRate: useCallback(() => {}, []),
    seek,
    state,
    items,
    unsupported,
    divergenceUs: 0,
    lifecycle,
    // One player, so there is no half to stall: the recovery this reported was
    // the video player running while the audio player had stopped, or the
    // reverse. @see docs/research/preview-acceptance.md
    stall: null,
  }
}
