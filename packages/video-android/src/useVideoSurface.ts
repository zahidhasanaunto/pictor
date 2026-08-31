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
  create(width: number, height: number): { textureId: number; ok: boolean; generation: number }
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

  const report = useCallback((next: number, message: string) => {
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
    if (!AndroidVideoPlayer.installVideoSurface()) {
      setError('installVideoSurface failed')
      return
    }
    const published = (globalThis as unknown as { __pictorVideoSurface?: VideoSurfaceHandle })
      .__pictorVideoSurface
    if (!published) {
      setError('__pictorVideoSurface missing')
      return
    }
    handleRef.current = published

    // Already live: reuse it. Rebuilding leaks the previous GL texture and makes
    // Media3 drop and re-create its output for no reason.
    if (published.alive() && published.generation() !== NO_SURFACE) {
      liveRef.current = published.generation()
      setError('')
      setGeneration(published.generation())
      return
    }

    runOnUI(() => {
      'worklet'
      const created = published.create(width, height)
      textureId.value = created.textureId
      // Reported from here, after the texture and the native Surface both
      // exist. This line is the only moment at which saying so is true.
      if (!created.ok || created.textureId <= 0) {
        runOnJS(report)(NO_SURFACE, 'surface create failed')
        return
      }
      runOnJS(report)(created.generation, '')
    })()
  }, [enabled, width, height, textureId, report])

  useEffect(() => {
    ensure()
  }, [ensure])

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
