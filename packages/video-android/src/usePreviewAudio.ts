import {
  compileAudioMixProgram,
  type ExportSourceContext,
  type MediaSource,
  type VideoProject,
} from '@pictor/video-core'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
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
  driftCorrection,
  PREVIEW_DRIFT_TOLERANCE_US,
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
  play(atUs: number): void
  pause(): void
  seek(toUs: number): void
  setRate(rate: number): void
  /**
   * Compare the players and correct past the tolerance.
   *
   * Called from whatever already ticks; it does not own a timer, because a
   * second clock is a second opinion about what time it is.
   */
  checkDrift(videoUs: number, videoAtNs: number): number | null
  /** Cancel, release the player and drop the mix. */
  release(): void
}

/** @experimental */
export function usePreviewAudio(options: UsePreviewAudioOptions): PreviewAudioBinding {
  const { project, enabled = true } = options
  const resolveSource = useRef(options.resolveSource)
  resolveSource.current = options.resolveSource

  const [status, setStatus] = useState<PreviewAudioStatus>('source')
  const [error, setError] = useState<string | null>(null)
  const [readyKey, setReadyKey] = useState<string | null>(null)
  const [lastPrepareMs, setLastPrepareMs] = useState<number | null>(null)
  const [lastProfile, setLastProfile] = useState<unknown>(null)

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
      return { key: '', programJson: '', urisJson: '', unresolved: [] as string[] }
    }
    const program = compileAudioMixProgram(project)
    const resolved = resolveMixSources(project, program, (s, c) => resolveSource.current(s, c))
    const programJson = JSON.stringify(program)
    const urisJson = JSON.stringify(resolved.uris)
    return {
      key: resolved.unresolved.length > 0 ? '' : previewMixKey(programJson, urisJson),
      programJson,
      urisJson,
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
  }, [decision.status, unresolved, wanted.unresolved])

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
      setReadyKey(result.key)
      // Bounded: keep the one being played and let the rest go.
      sweepPreviewMixes([result.key])
    })
  }, [decision.shouldPrepare, wanted.key, wanted.programJson, wanted.urisJson, unresolved])

  const play = useCallback(
    (atUs: number) => {
      if (!decision.canPlay || decision.status !== 'ready') return
      const native = requireNative()
      // Seek before play, and both stamped: a start for a superseded mix is
      // dropped by native rather than played half a second late.
      native.previewAudioSeek(atUs, epoch.current)
      native.previewAudioPlay(epoch.current)
    },
    [decision.canPlay, decision.status],
  )

  const pause = useCallback(() => {
    try {
      requireNative().previewAudioPause()
    } catch {
      // Nothing loaded. Pausing what is not playing is not an error.
    }
  }, [])

  const seek = useCallback((toUs: number) => {
    try {
      requireNative().previewAudioSeek(toUs, epoch.current)
    } catch {
      // As above.
    }
  }, [])

  const setRate = useCallback((rate: number) => {
    try {
      // Preview rate only. Clip speed is already compiled into the mix, so
      // applying it here would apply it twice.
      requireNative().previewAudioSetRate(rate)
    } catch {
      // As above.
    }
  }, [])

  const checkDrift = useCallback(
    (videoUs: number, videoAtNs: number): number | null => {
      if (decision.status !== 'ready') return null
      let state: {
        ok?: boolean
        positionUs?: number
        monotonicNs?: number
        playing?: boolean
        epoch?: number
      }
      try {
        state = JSON.parse(requireNative().previewAudioState()) as typeof state
      } catch {
        return null
      }
      // Not playing, unreadable, or from a mix that has been replaced.
      if (state.ok !== true || state.playing !== true) return null
      if (Number(state.epoch) !== epoch.current) return null

      const { driftUs, correctToUs } = driftCorrection({
        videoUs,
        videoAtNs,
        audioUs: Number(state.positionUs ?? 0),
        audioAtNs: Number(state.monotonicNs ?? videoAtNs),
        toleranceUs: options.toleranceUs ?? PREVIEW_DRIFT_TOLERANCE_US,
      })
      if (correctToUs !== null) {
        requireNative().previewAudioSeek(correctToUs, epoch.current)
      }
      return driftUs
    },
    [decision.status, options.toleranceUs],
  )

  const release = useCallback(() => {
    cancelPreviewMix()
    try {
      requireNative().previewAudioPause()
      requireNative().previewAudioRelease()
      requireNative().previewMuteSourceAudio(false)
    } catch {
      // Teardown paths overlap on purpose; each must be safe after the others.
    }
    preparingKey.current = null
    setReadyKey(null)
  }, [])

  /* Backgrounding and unmount both stop work and give the player back. */
  useEffect(() => release, [release])

  return {
    status: unresolved ? 'failed' : status,
    error,
    canPlay: !unresolved && decision.canPlay,
    ready: decision.status === 'ready',
    lastPrepareMs,
    lastProfile,
    play,
    pause,
    seek,
    setRate,
    checkDrift,
    release,
  }
}
