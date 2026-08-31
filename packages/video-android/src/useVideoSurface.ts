import { useCallback, useEffect, useRef, useState } from 'react'
import { AppState, type AppStateStatus } from 'react-native'
import { runOnJS, runOnUI, useSharedValue } from 'react-native-reanimated'
import { NO_SURFACE } from './playlistSession'
import { AndroidVideoPlayer } from './player'
import { nextOwnerToken, surfaceOwner, type SurfaceCreateResult } from './surfaceOwner'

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
 * and the native `Surface` both exist, and it carries **the generation native
 * assigned**. This hook keeps no counter of its own: a second counter is a
 * second answer to "which surface is live", and the fault it replaced was
 * exactly two answers disagreeing.
 *
 * ## Level-triggered, not one-shot
 *
 * The surface is re-examined whenever the app returns to the foreground, and
 * marked unavailable when it leaves. Backgrounding is the ordinary case, not an
 * edge case: choosing media means going to another activity and coming back, and
 * the clips arrive in the document *while there is no surface to prepare
 * against*. Anything that only reacts to the document changing has already
 * missed its chance by the time it returns.
 *
 * ## Serialisation is process-wide
 *
 * Creation is arbitrated by {@link surfaceOwner}, a module-level singleton,
 * because the thing it guards — the one external texture — is one per process.
 * A lock held per hook instance is no lock at all: a remount brings a fresh one,
 * two creates overlap, and the second overwrites the native handles the first is
 * still holding. Nor does unmounting release it: the earlier attempt is still
 * out on the UI runtime and will still come back.
 *
 * A surface built by an attempt whose owner has since gone is **released**, not
 * ignored. It exists, it is registered, and Media3 could attach to it.
 *
 * @experimental
 */

/** How often to retry creating a surface while there is none, in milliseconds. */
const CREATE_RETRY_MS = 250

/**
 * The one stable slot, installed on first ask.
 *
 * Synchronous, and callable during a render, because the consumer has to be able
 * to capture it *before* any surface exists. An effect is too late: the frame
 * callback is built on the first render, and anything it captures then is what
 * it keeps.
 *
 * The object never changes. `create` fills its target in place and retirement
 * clears it, so every call through it resolves to whatever the slot points at
 * now. There is deliberately nothing replaceable to hold.
 *
 * @experimental
 */
export function videoSurfaceSlot(): VideoSurfaceHandle | undefined {
  const published = (globalThis as unknown as { __pictorVideoSurface?: VideoSurfaceHandle })
    .__pictorVideoSurface
  if (published) return published
  if (!AndroidVideoPlayer.installVideoSurface()) return undefined
  return (globalThis as unknown as { __pictorVideoSurface?: VideoSurfaceHandle })
    .__pictorVideoSurface
}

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
  /** Release a named generation. Does nothing if it is not the one held. */
  releaseGeneration(generation: number): boolean
}

/** @experimental */
export interface VideoSurface {
  /**
   * The stable slot.
   *
   * Available from the first render and never replaced, so a consumer captures
   * it once and reads through it. It answers `generation() === 0` while empty,
   * which is how a renderer knows there is nothing to draw — a null would have
   * to be captured, and a captured null is what it stays.
   */
  surface: unknown | undefined
  /**
   * The live generation, exactly as native reported it. 0 when there is none.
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
  const [readiness, setReadiness] = useState({ generation: NO_SURFACE, error: '' })
  // Resolved during render, not in an effect: a consumer building a frame
  // callback on its first render must have the slot to capture by then.
  const handleRef = useRef<VideoSurfaceHandle | undefined>(undefined)
  if (!handleRef.current) handleRef.current = videoSurfaceSlot()
  const textureId = useSharedValue(0)

  /** This hook instance's identity, so the owner can tell it from a remount. */
  const tokenRef = useRef(0)
  if (tokenRef.current === 0) tokenRef.current = nextOwnerToken()
  const token = tokenRef.current

  const [attempt, setAttempt] = useState(0)

  const ownerRef = useRef<ReturnType<typeof surfaceOwner> | undefined>(undefined)

  /**
   * Resolve an attempt on the process-wide owner.
   *
   * Reached through `runOnJS` from inside the worklet, which is the only place
   * that can honestly say the texture and the `Surface` exist.
   */
  const complete = useCallback((result: SurfaceCreateResult) => {
    ownerRef.current?.complete(result)
  }, [])

  const owner = surfaceOwner({
    create() {
      const published = handleRef.current
      if (!published) {
        complete({ ok: false, generation: 0, textureId: 0, error: '__pictorVideoSurface missing' })
        return
      }
      runOnUI(() => {
        'worklet'
        const created = published.create(width, height)
        textureId.value = created.textureId
        if (created.ok && !(created.generation > 0)) {
          runOnJS(complete)({
            ok: false,
            generation: 0,
            textureId: created.textureId,
            error: 'adapter too old: create() reports no generation',
          })
          return
        }
        runOnJS(complete)({
          ok: created.ok && created.textureId > 0,
          generation: created.generation,
          textureId: created.textureId,
          // The native reason, not a summary of it. "No EGL context current on
          // this thread" and "no JNIEnv" send a reader to different places.
          error: created.ok ? '' : created.error || 'surface create failed',
        })
      })()
    },
    retire(generation: number) {
      const published = handleRef.current
      if (!published || typeof published.releaseGeneration !== 'function') return
      // On the UI runtime, because deleting a GL texture needs the context that
      // owns it to be current — which is true on exactly one thread.
      runOnUI(() => {
        'worklet'
        published.releaseGeneration(generation)
      })()
    },
  })
  ownerRef.current = owner

  useEffect(() => {
    const unsubscribe = owner.subscribe(() => setReadiness(owner.readiness))
    setReadiness(owner.readiness)
    return unsubscribe
  }, [owner])

  const ensure = useCallback(() => {
    if (!enabled) return
    // Through the same accessor the first render used. Calling
    // `installVideoSurface` again here is what produced two host objects: the
    // consumer captured the one installed during render, `create` ran on the one
    // this effect installed over it, and the two reported different generations
    // forever with neither being wrong about itself.
    const published = videoSurfaceSlot()
    if (!published) {
      setReadiness((prev) => ({ ...prev, error: '__pictorVideoSurface missing' }))
      return
    }
    handleRef.current = published

    // Already live: adopt it rather than build a second. Guarded because an
    // adapter built before these accessors answers `undefined`, and calling that
    // throws inside an effect — which presents as a blank screen rather than as
    // the version mismatch it is.
    if (
      typeof published.alive === 'function' &&
      typeof published.generation === 'function' &&
      published.alive() &&
      published.generation() !== NO_SURFACE
    ) {
      owner.adopt(published.generation(), token)
      return
    }

    owner.request(token)
  }, [enabled, owner, token])

  useEffect(() => {
    ensure()
  }, [ensure, attempt])

  /**
   * Keep asking until there is a surface.
   *
   * `create` needs Skia's GL context current on the UI runtime, and that is only
   * true once a canvas has drawn — which has not happened when this hook's first
   * effect runs. Measured on a Pixel 7: the first attempt returns "no EGL
   * context current on this thread", and a later one succeeds.
   *
   * A retry rather than a wait on some readiness signal, because there is no
   * such signal: the context becoming current is a side effect of rendering, not
   * an event anything publishes. The owner refuses to overlap attempts, so
   * asking often is safe.
   */
  useEffect(() => {
    if (!enabled) return
    if (readiness.generation !== NO_SURFACE) return
    const id = setInterval(() => setAttempt((n) => n + 1), CREATE_RETRY_MS)
    return () => clearInterval(id)
  }, [enabled, readiness.generation])

  useEffect(() => {
    if (!enabled) return
    const onChange = (status: AppStateStatus) => {
      if (status === 'active') {
        // Level-triggered: ask again rather than assume the answer survived.
        ensure()
        return
      }
      // This owner is gone for now. The lock is deliberately not released — an
      // attempt on the UI runtime is still out there — and a surface it produces
      // will be retired rather than published to nobody.
      owner.retireOwner(token)
    }
    const subscription = AppState.addEventListener('change', onChange)
    return () => subscription.remove()
  }, [enabled, ensure, owner, token])

  useEffect(() => () => owner.retireOwner(token), [owner, token])

  return {
    // Always the slot, never undefined once installed. Gating this on readiness
    // is what put a null into the consumer's closure and kept it there.
    surface: handleRef.current,
    generation: readiness.generation,
    error: readiness.error,
  }
}
