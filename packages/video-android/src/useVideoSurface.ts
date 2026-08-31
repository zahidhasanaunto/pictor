import { useCallback, useEffect, useRef, useState } from 'react'
import { AppState, type AppStateStatus } from 'react-native'
import { runOnJS, runOnUI, useSharedValue } from 'react-native-reanimated'
import { NO_SURFACE, isCurrentGeneration } from './playlistSession'
import { AndroidVideoPlayer } from './player'

/**
 * The presentation surface, and whether it is usable *right now*.
 *
 * This was host code, and every host would have got it wrong in the same way.
 * `create()` must run on the UI runtime, where Skia's GL context lives, and
 * `runOnUI` **schedules** that rather than performing it — so a host that sets
 * its state beside the call declares the surface ready a frame or two before the
 * texture exists. A playlist built in that window is refused outright, and the
 * editor shows clips on the timeline with a player holding nothing.
 *
 * Readiness is therefore reported from *inside* the worklet, after the texture
 * and the native Surface both exist, and it carries a **generation**. Without a
 * generation a caller only knows that *a* surface exists, which cannot
 * distinguish the one it prepared against from the one that replaced it while
 * the system picker was open.
 *
 * ## Level-triggered, not one-shot
 *
 * The surface is re-examined whenever the app comes back to the foreground, and
 * marked unavailable when it leaves. Backgrounding is the ordinary case, not an
 * edge case: choosing media means going to another activity and coming back,
 * and the clips arrive in the document *while there is no surface to prepare
 * against*. Anything that only reacts to the document changing has already
 * missed its chance by the time it returns.
 *
 * An existing live surface is reused rather than rebuilt. Rebuilding leaks the
 * previous GL texture and makes Media3 drop and re-create its output, which
 * costs frames for nothing.
 *
 * @experimental
 */

/** How often to retry creating a surface while there is none, in milliseconds. */
const CREATE_RETRY_MS = 250

/** @experimental */
export interface VideoSurfaceOptions {
  /** Backing size of the texture. Frames are scaled into it. */
  width: number
  height: number
  enabled?: boolean
}

/**
 * The surface as the UI runtime sees it.
 *
 * Structural rather than an imported Android type: nothing platform-specific
 * reaches Pictor's public API.
 *
 * @experimental
 */
export interface VideoSurfaceHandle {
  create(
    width: number,
    height: number,
  ): { textureId: number; ok: boolean; generation: number; error?: string }
  generation(): number
  alive(): boolean
}

/** @experimental */
export interface VideoSurface {
  /**
   * The published host object, or undefined until one is live.
   *
   * Pass to `useExternalTexture`. It is deliberately undefined rather than a
   * dead object while there is no surface, so a renderer cannot draw from one.
   */
  surface: unknown | undefined
  /**
   * The live surface generation, or 0 when there is none.
   *
   * Feed to `useMedia3Playback`. Every change is a reason to reconcile the
   * playlist, including the change back to 0.
   */
  generation: number
  /** Failure to install or create, for a host's error slot. Empty when healthy. */
  error: string
}

/** @experimental */
export function useVideoSurface(options: VideoSurfaceOptions): VideoSurface {
  const { width, height, enabled = true } = options
  const [generation, setGeneration] = useState(NO_SURFACE)
  const [error, setError] = useState('')
  const handleRef = useRef<VideoSurfaceHandle | undefined>(undefined)
  const textureId = useSharedValue(0)

  /**
   * The newest generation this hook has asked for.
   *
   * A create scheduled before a background can land after the foreground that
   * replaced it, looking exactly like a valid result. Compared rather than
   * trusted.
   */
  const liveRef = useRef(NO_SURFACE)

  /**
   * A create scheduled and not yet reported on.
   *
   * `runOnUI` then `runOnJS` is a two-hop round trip, and the retry below fires
   * on a timer: without this, a second attempt starts before the first has
   * answered. Every attempt registers a **new** generation and leaks the
   * previous GL texture, so the symptom is the hook reporting `g2` while the
   * adapter has already moved on to `live3` — the same counter, two surfaces
   * apart, with the extra one abandoned.
   */
  const inFlight = useRef(false)

  const report = useCallback((next: number, message: string) => {
    inFlight.current = false
    if (message) setError(message)
    if (next === NO_SURFACE) return
    // A late report from a surface that has since been replaced.
    if (liveRef.current !== NO_SURFACE && !isCurrentGeneration(next, liveRef.current)) return
    liveRef.current = next
    setError('')
    setGeneration(next)
  }, [])

  const ensure = useCallback(() => {
    if (!enabled) return
    if (inFlight.current) return
    if (!AndroidVideoPlayer.installVideoSurface()) {
      setError('installVideoSurface failed')
      return
    }
    setError('')
    const published = (globalThis as unknown as { __pictorVideoSurface?: VideoSurfaceHandle })
      .__pictorVideoSurface
    if (!published) {
      setError('__pictorVideoSurface missing')
      return
    }
    handleRef.current = published

    // Already live: reuse it. Rebuilding leaks the previous GL texture and makes
    // Media3 drop and re-create its output for no reason.
    //
    // Guarded rather than called blindly: an older adapter's host object has
    // neither method, and `undefined()` throws inside an effect, which surfaces
    // as a blank screen rather than as the version mismatch it is.
    if (
      typeof published.alive === 'function' &&
      typeof published.generation === 'function' &&
      published.alive() &&
      published.generation() !== NO_SURFACE
    ) {
      liveRef.current = published.generation()
      setError('')
      setGeneration(published.generation())
      return
    }

    inFlight.current = true
    runOnUI(() => {
      'worklet'
      const created = published.create(width, height)
      textureId.value = created.textureId
      // `generation` is reported by `create` itself. An adapter built before it
      // existed returns undefined, which would look like "no surface" forever
      // rather than like the mismatch it is.
      if (created.ok && !(created.generation > 0)) {
        runOnJS(report)(NO_SURFACE, 'adapter too old: create() reports no generation')
        return
      }
      // Reported from here, after the texture and the native Surface both
      // exist. This line is the only moment at which saying so is true.
      if (!created.ok || created.textureId <= 0) {
        // The native reason, not a summary of it. The two that actually happen
        // are "no EGL context current on this thread" and "no JNIEnv", and they
        // send a reader to completely different places.
        runOnJS(report)(NO_SURFACE, created.error ? created.error : 'surface create failed')
        return
      }
      runOnJS(report)(created.generation, '')
    })()
  }, [enabled, width, height, textureId, report])

  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    ensure()
  }, [ensure, attempt])

  /**
   * Keep asking until there is a surface.
   *
   * `create` needs Skia's GL context current on the UI runtime, and that is only
   * true once a canvas has drawn — which has not happened when this hook's first
   * effect runs. Measured on a Pixel 7: the first attempt returns "no EGL
   * context current on this thread", and the next one succeeds.
   *
   * A retry rather than a wait on some readiness signal, because there is no
   * such signal to wait on: the context becoming current is a side effect of
   * rendering, not an event anything publishes. Level-triggered for the same
   * reason everything else here is — the question "is there a surface" has an
   * answer at every moment, and this asks it again rather than assuming the
   * first answer was final.
   */
  useEffect(() => {
    if (!enabled) return
    if (generation !== NO_SURFACE) return
    const id = setInterval(() => setAttempt((n) => n + 1), CREATE_RETRY_MS)
    return () => clearInterval(id)
  }, [enabled, generation])

  useEffect(() => {
    if (!enabled) return
    const onChange = (status: AppStateStatus) => {
      if (status === 'active') {
        // Level-triggered: ask again rather than assuming the answer survived.
        ensure()
        return
      }
      // Marked unavailable rather than left stale. A player attached to a
      // surface nobody is watching decodes, releases frames and reports no
      // error, which is the hardest possible thing to notice.
      liveRef.current = NO_SURFACE
      setGeneration(NO_SURFACE)
    }
    const subscription = AppState.addEventListener('change', onChange)
    return () => subscription.remove()
  }, [enabled, ensure])

  return {
    surface: generation === NO_SURFACE ? undefined : handleRef.current,
    generation,
    error,
  }
}
