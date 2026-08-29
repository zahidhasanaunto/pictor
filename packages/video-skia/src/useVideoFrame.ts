import { type VideoController } from '@pictor/video-android'
import { Skia, type SkImage } from '@shopify/react-native-skia'
import { useCallback, useEffect, useMemo, useRef } from 'react'
import {
  runOnUI,
  useFrameCallback,
  useSharedValue,
  type SharedValue,
} from 'react-native-reanimated'
import { cacheSize, dropOtherLanes, imageFor, laneCache } from './frameCache'

/**
 * Frames to let pass between clearing the image and disposing it.
 *
 * One is enough in principle — the canvas re-renders without the image — and
 * two costs 33 ms of teardown against a class of bug that is invisible until a
 * fifth session has stranded 130 MB.
 */
const DRAIN_FRAMES = 2

/** How long to wait for those frames before disposing anyway. */
const DRAIN_TIMEOUT_MS = 250

/** @experimental */
export interface VideoFrame {
  /** The image to draw. Read by Skia on the UI thread. */
  image: SharedValue<SkImage | null>
  /**
   * Release everything this hook owns, then resolve.
   *
   * **The host must await this before releasing the native session.** In order,
   * on the UI runtime: stop the frame callback, clear the displayed image,
   * dispose every cached image, and retire the displayed slot. Only then may
   * the decoder drain retirements and free its reader, codec and audio track.
   *
   * Doing it the other way round frees an `Image` and its `HardwareBuffer`
   * while Skia still holds textures onto them. React's effect-cleanup order
   * cannot express this: it is not a parent/child relationship, and the
   * disposal has to happen on a different thread from the release.
   *
   * Safe to call more than once; the second call does nothing.
   */
  shutdown: () => Promise<void>
  /** How many images are held. Bounded by the buffer pool. Diagnostics only. */
  cached: SharedValue<number>
}

/**
 * Drive presentation from the UI runtime.
 *
 * Everything on the frame path happens inside one worklet on the render
 * thread: read the authoritative media time, select the frame that is due,
 * take its `SkImage`, publish it, and retire the slot it replaced. **No JS
 * runs per frame** — no `requestAnimationFrame`, no bridge call, no React
 * render, no disposal scheduled back onto the JS thread.
 *
 * Details that are not incidental:
 *
 * - The `SkImage` must be created here. A GPU-backed image belongs to the
 *   context of the thread that created it; built on the JS thread it draws
 *   nothing at all — silently, with no error.
 * - Images are imported once per native buffer and reused, never rebuilt per
 *   frame. Importing per frame leaked ~26 KB a frame inside the GL driver.
 * - The callback is always registered active and gated inside itself, rather
 *   than passing `enabled` as `autostart`. The hook does not re-arm when that
 *   argument changes, so a callback created while disabled stays dead — which
 *   is why nothing was drawn at all until this was found.
 *
 * @experimental
 */
export function useVideoFrame(
  /**
   * Must already exist when this hook first runs.
   *
   * `useFrameCallback` registers the closure it is given once and keeps it, so
   * a controller that arrives later is never seen. Mount the component that
   * calls this only once the player is prepared. Parking the controller in a
   * shared value and reading it each tick looks tidier and costs a per-frame
   * re-wrap of the host object into JS.
   */
  controller: VideoController,
  /**
   * `laneId:laneGeneration` for the session's presentation lane, from
   * `player.stats()`.
   *
   * Imported images belong to a lane, not to this component: the lane's buffers
   * outlive the session, so the same addresses come back and nothing is
   * imported twice. A rebuilt lane changes the key, and its predecessor's
   * images are dropped rather than shown against buffers they do not describe.
   */
  laneKey: string,
  enabled = true,
  /**
   * Debug: keep selecting and retiring, but build no `SkImage`.
   *
   * Splits the frame path in two so a memory slope can be attributed to image
   * creation or to the pipeline behind it. Temporary; not part of the surface.
   */
  debugNoImage?: SharedValue<boolean>,
  /**
   * UI-frame callbacks observed, and any error the worklet hit.
   *
   * Supplied by the caller so they outlive this hook's mount. A callback that
   * never fires and one that fires and throws are indistinguishable from the
   * JS side, and the difference decides where to look.
   */
  ticks?: SharedValue<number>,
  error?: SharedValue<string>,
): VideoFrame {
  const image = useSharedValue<SkImage | null>(null)
  /** Slot backing the displayed image, so it can be retired when replaced. */
  const slot = useSharedValue(-1)
  /**
   * Teardown state machine, run on the UI runtime.
   *
   * `0` running, `1` draining, `2` done. The image is cleared, the canvas is
   * given a frame to stop referencing it, and only then is the slot handed
   * back. The cached images are **not** disposed: they belong to the lane, not
   * to this component, and the next session will want them.
   */
  const phase = useSharedValue(0)
  /** Frames observed since the image was cleared. */
  const drained = useSharedValue(0)
  const cached = useSharedValue(0)

  const generation = useMemo(() => Number(laneKey.split(':')[1] ?? 0), [laneKey])

  useEffect(() => {
    // Whatever a previous lane incarnation imported is unreachable now. On
    // 2.2.12 letting go does not reclaim it, but it does stop a stale image
    // being drawn against buffers it no longer describes.
    runOnUI(() => {
      'worklet'
      dropOtherLanes<SkImage>(laneKey)
    })()
  }, [laneKey])

  useFrameCallback(() => {
    'worklet'
    if (ticks) ticks.value += 1

    if (phase.value === 1) {
      // The canvas has now rendered at least once without the image, so
      // nothing downstream is holding it.
      drained.value += 1
      if (drained.value >= DRAIN_FRAMES) {
        const displayed = slot.value
        if (displayed >= 0) controller.retire(displayed)
        slot.value = -1
        phase.value = 2
      }
      return
    }
    if (phase.value !== 0 || !enabled) return
    try {
      const picked = controller.select(controller.mediaTimeUs())
      if (picked < 0) return // nothing new is due; hold what is shown

      if (debugNoImage?.value) {
        controller.retire(picked)
        return
      }

      const pointer = controller.selectedPointer()
      const cache = laneCache<SkImage>(laneKey, generation)
      const next = imageFor(cache, generation, String(pointer), () =>
        Skia.Image.MakeImageFromNativeBuffer(pointer),
      )
      if (!next) return // torn down between the select and here

      const previousSlot = slot.value
      image.value = next
      slot.value = picked
      cached.value = cacheSize(cache)

      // Not disposed: the image is kept for the next time this buffer comes
      // round. Retiring hands the buffer back to the decoder, which is safe
      // because it is no longer the one being drawn.
      if (previousSlot >= 0 && previousSlot !== picked) controller.retire(previousSlot)
    } catch (e) {
      if (error) error.value = String(e).slice(0, 120)
    }
  }, true)

  const done = useRef(false)

  const shutdown = useCallback(() => {
    if (done.current) return Promise.resolve()
    done.current = true
    return new Promise<void>((resolve) => {
      const settle = () => {
        if (settled) return
        settled = true
        resolve()
      }
      let settled = false

      runOnUI(() => {
        'worklet'
        phase.value = 1 // 1. no further frame work; begin draining
        drained.value = 0
        image.value = null // 2. the canvas stops referencing it
      })()

      // Steps 3 and 4 run from the frame callback once the canvas has let go.
      const started = Date.now()
      const poll = setInterval(() => {
        if (phase.value === 2) {
          clearInterval(poll)
          settle()
          return
        }
        // The frame callback stops when the screen does. Rather than hang the
        // host's teardown, dispose from here and accept the ordering risk.
        if (Date.now() - started > DRAIN_TIMEOUT_MS) {
          clearInterval(poll)
          runOnUI(() => {
            'worklet'
            const displayed = slot.value
            if (displayed >= 0) controller.retire(displayed)
            slot.value = -1
            phase.value = 2
          })()
          setTimeout(settle, 32)
        }
      }, 8)
    })
  }, [controller, drained, image, phase, slot])

  // A net, not the mechanism. If the host forgets to await `shutdown` this
  // still disposes, but it cannot promise to finish before the host releases
  // the native session — which is exactly why `shutdown` exists.
  useEffect(() => () => void shutdown(), [shutdown])

  return { image, shutdown, cached }
}
