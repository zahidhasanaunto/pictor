import {
  compileAudioMixProgram,
  type ExportSourceContext,
  type MediaSource,
  type VideoProject,
} from '@pictor-sdk/video-core'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { publishState } from './previewAudioDiagnostics'
import { resolveMixSources } from './mixSources'
import { requireNative } from './player'
import {
  cancelPreviewMix,
  preparePreviewMix,
  previewMixKey,
  sweepPreviewMixes,
} from './previewMix'
import {
  decidePreviewAudio,
  type PreviewAudioStatus,
} from './previewAudioSession'

/**
 * Preview audio, bound to a screen's lifetime.
 *
 * The decisions live in `previewAudioSession.ts` and the mixing lives in
 * native; this is the part that acts — starting jobs, loading the player,
 * muting the other one, and refusing to publish an answer that has been
 * superseded.
 *
 * ## Epochs
 *
 * Every load, play and seek carries the epoch of the mix it belongs to. A
 * callback or a correction arriving with an older epoch is from a mix that has
 * since been replaced, and acting on it would move the picture to match audio
 * that is no longer playing. The epoch is bumped on every publish, so a late
 * result cannot masquerade as the current one.
 *
 * @experimental
 */

/** @experimental */
export interface UsePreviewAudioOptions {
  project: VideoProject
  /** The same resolver the exporter is given. */
  resolveSource: (source: MediaSource, context: ExportSourceContext) => string | null | undefined
  /** Off entirely — for a screen that never plays. */
  enabled?: boolean
  /** How far apart the players may drift before audio is moved. */
  toleranceUs?: number
}

/** @experimental */
export interface PreviewAudioBinding {
  status: PreviewAudioStatus
  /** A sentence for a person when preparation failed. */
  error: string | null
  /** Whether playback may run. False while preparing or after a failure. */
  canPlay: boolean
  /** True once a mix matching the document is loaded. */
  ready: boolean
  /** How long the last preparation took, in ms. Null when it was cached. */
  lastPrepareMs: number | null
  /** Where that time went. Null for a cached mix. */
  lastProfile: unknown
  /*
    `play`, `pause`, `seek`, `setRate` and `checkDrift` were here.

    They were the second half of a two-player preview: this hook played the
    prepared mix on its own player while the video player played the picture,
    and `checkDrift` compared them and corrected past a tolerance. The preview
    now plays both from one composition on one clock, so there is no second
    position to compare and nothing to correct — the correction was a seek, and
    a seek at a clip seam cost the decode it was trying to cover.

    What is left is preparation: compile the program, produce the file, and say
    whether it is ready. The composition opens it. @see useCompositionPlayback
  */
  /**
   * The prepared mix, for a composition that carries the sound itself.
   *
   * Null until one matching the document exists. The preview plays audio and
   * video from one composition on one clock, so what this hook contributes is
   * the prepared program — the file and how long it runs — rather than a second
   * player to keep in step with the first. `play`, `pause`, `seek`, `setRate`
   * and `checkDrift` are what is left of that second player and are no longer
   * part of the preview path.
   */
  mix: { uri: string; durationUs: number } | null
  /** Cancel, release the player and drop the mix. */
  release(): void
}

/** @experimental */
export function usePreviewAudio(options: UsePreviewAudioOptions): PreviewAudioBinding {
  const { project, enabled = true } = options
  const resolveSource = useRef(options.resolveSource)
  resolveSource.current = options.resolveSource

  const [status, setStatusState] = useState<PreviewAudioStatus>('source')
  const [error, setErrorState] = useState<string | null>(null)
  const [readyKey, setReadyKeyState] = useState<string | null>(null)
  const [lastPrepareMs, setLastPrepareMsState] = useState<number | null>(null)
  const [lastProfile, setLastProfileState] = useState<unknown>(null)
  const [mix, setMix] = useState<{ uri: string; durationUs: number } | null>(null)

  /*
    Every publication goes through one seam. Five setters scattered across
    three effects is exactly the shape that makes "does rendering cause this"
    unanswerable, and routing them here costs a call and makes it a switch.
    See `previewAudioDiagnostics`.
  */
  // Memoized so each publisher has one identity for the hook's whole life:
  // React's setters are stable, so these never rebuild, and the effects below
  // can depend on them without that dependency meaning anything at runtime.
  const setStatus = useMemo(() => publishState('status', setStatusState), [setStatusState])
  const setError = useMemo(() => publishState('error', setErrorState), [setErrorState])
  const setReadyKey = useMemo(
    () => publishState('readyKey', setReadyKeyState),
    [setReadyKeyState],
  )
  const setLastPrepareMs = useMemo(
    () => publishState('lastPrepareMs', setLastPrepareMsState),
    [setLastPrepareMsState],
  )
  const setLastProfile = useMemo(
    () => publishState('lastProfile', setLastProfileState),
    [setLastProfileState],
  )

  const preparingKey = useRef<string | null>(null)
  const failedKey = useRef<string | null>(null)
  const epoch = useRef(0)
  const mounted = useRef(true)

  /**
   * What this document wants, and what it needs to decode.
   *
   * Recomputed whenever the project changes and keyed by the compiled program,
   * so an edit that cannot change the sound produces the same key and starts
   * nothing.
   */
  const wanted = useMemo(() => {
    if (!enabled || project.audio.length === 0) {
      return {
        key: '',
        programJson: '',
        urisJson: '',
        durationUs: 0,
        unresolved: [] as string[],
      }
    }
    const program = compileAudioMixProgram(project)
    const resolved = resolveMixSources(project, program, (s, c) => resolveSource.current(s, c))
    const programJson = JSON.stringify(program)
    const urisJson = JSON.stringify(resolved.uris)
    return {
      key: resolved.unresolved.length > 0 ? '' : previewMixKey(programJson, urisJson),
      programJson,
      urisJson,
      durationUs: Number(program.durationUs),
      unresolved: resolved.unresolved,
    }
  }, [project, enabled])

  const decision = decidePreviewAudio({
    wantedKey: wanted.key,
    readyKey,
    preparingKey: preparingKey.current,
    failedKey: failedKey.current,
  })

  /* A source that cannot be resolved is a failure with a name, not a wait. */
  const unresolved = wanted.unresolved.length > 0 && enabled && project.audio.length > 0

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  /** Silence the other player exactly when the mix owns the sound. */
  useEffect(() => {
    if (!enabled) return
    try {
      requireNative().previewMuteSourceAudio(decision.muteSourceAudio || unresolved)
    } catch {
      // No adapter. The decision still stands for everything else.
    }
  }, [decision.muteSourceAudio, unresolved, enabled])

  useEffect(() => {
    if (unresolved) {
      setStatus('failed')
      setError(wanted.unresolved[0] ?? 'a sound could not be read')
      return
    }
    setStatus(decision.status)
    if (decision.status !== 'failed') setError(null)
  }, [decision.status, unresolved, wanted.unresolved, setError, setStatus])

  /** Start a job when the document wants a mix nobody is preparing. */
  useEffect(() => {
    if (!decision.shouldPrepare || unresolved) return
    const key = wanted.key
    preparingKey.current = key
    const jobId = `preview-${key.slice(0, 8)}-${epoch.current + 1}`
    const startedAt = Date.now()

    void preparePreviewMix(jobId, wanted.programJson, wanted.urisJson).then((result) => {
      if (!mounted.current) return
      /*
        Two independent staleness checks, and both are needed. The job may have
        been superseded inside native — it says so — and the document may have
        moved on while the promise was in flight, which native cannot know.
      */
      if (result.ok === false && result.superseded) return
      if (key !== preparingKey.current) return
      preparingKey.current = null

      if (result.ok === false) {
        failedKey.current = key
        setError(result.reason)
        setStatus('failed')
        return
      }

      failedKey.current = null
      epoch.current += 1
      setLastPrepareMs(result.cached ? null : Date.now() - startedAt)
      setLastProfile(result.cached ? null : (result.profile ?? null))
      try {
        requireNative().previewAudioLoad(result.uri, epoch.current)
      } catch {
        failedKey.current = key
        setError('the prepared mix could not be opened')
        setStatus('failed')
        return
      }
      /*
        Published for the composition, which is what plays it.

        The duration comes from the compiled program rather than from the file:
        it is the length the mix was trimmed to, and taking it from the compiler
        keeps it on the same side of the boundary as every other timing value.
      */
      setMix({ uri: result.uri, durationUs: Number(wanted.durationUs) })
      setReadyKey(result.key)
      // Bounded: keep the one being played and let the rest go.
      sweepPreviewMixes([result.key])
    })
  }, [
    decision.shouldPrepare,
    wanted.key,
    wanted.programJson,
    wanted.urisJson,
    unresolved,
    setError,
    setLastPrepareMs,
    setLastProfile,
    setReadyKey,
    setStatus,
  ])

  /*
    The second player's transport lived here: `play`, `pause`, `seek`,
    `setRate` and `checkDrift`.

    Deleted with the architecture that needed them. The preview plays the mix
    from the composition, on the same clock as the picture, so there is no
    second position to seek, rate or compare. `previewSyncStop` survives in
    `release` because a preparation in flight still has to be abandoned.
  */

  const release = useCallback(() => {
    cancelPreviewMix()
    try {
      requireNative().previewSyncStop('release')
      requireNative().previewAudioRelease()
      requireNative().previewMuteSourceAudio(false)
    } catch {
      // Teardown paths overlap on purpose; each must be safe after the others.
    }
    preparingKey.current = null
    setReadyKey(null)
    setMix(null)
  }, [setReadyKey])

  /* Backgrounding and unmount both stop work and give the player back. */
  useEffect(() => release, [release])

  return {
    status: unresolved ? 'failed' : status,
    error,
    canPlay: !unresolved && decision.canPlay,
    ready: decision.status === 'ready',
    lastPrepareMs,
    lastProfile,
    // Null until a mix matching the document is ready, so a composition built
    // from it is never built from a stale one.
    mix: decision.status === 'ready' ? mix : null,
    release,
  }
}
