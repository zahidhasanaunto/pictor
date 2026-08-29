import { type VideoController } from '@pictor/video-android'
import { Skia, type SkImage } from '@shopify/react-native-skia'
import { useEffect } from 'react'
import {
  runOnUI,
  useFrameCallback,
  useSharedValue,
  type SharedValue,
} from 'react-native-reanimated'

/**
 * Drive presentation from the UI runtime.
 *
 * Everything on the frame path happens inside one worklet on the render
 * thread: read the authoritative media time, select the frame that is due,
 * build its `SkImage`, publish it, and release the one it replaced. **No JS
 * runs per frame** — no `requestAnimationFrame`, no bridge call, no React
 * render, no disposal scheduled back onto the JS thread.
 *
 * Details that are not incidental:
 *
 * - The `SkImage` must be created here. A GPU-backed image belongs to the
 *   context of the thread that created it; built on the JS thread it draws
 *   nothing at all — silently, with no error.
 * - Images are imported once per native buffer and reused, never rebuilt per
 *   frame. Retirement happens only from here, and only for a slot that is no
 *   longer the one being drawn.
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
  enabled = true,
  /**
   * Debug: keep selecting and retiring, but build no `SkImage`.
   *
   * Splits the frame path in two so a memory slope can be attributed to image
   * creation or to the pipeline behind it, without rebuilding between the two
   * conditions. Temporary; not part of the intended surface.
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
): SharedValue<SkImage | null> {
  const image = useSharedValue<SkImage | null>(null)
  /** Slot backing the displayed image, so it can be retired when replaced. */
  const slot = useSharedValue(-1)
  /**
   * One `SkImage` per native buffer, keyed by its address.
   *
   * The reader recycles a small fixed pool of `AHardwareBuffer`s, so this is
   * bounded by the pool size — nine entries for a 1080p clip in practice —
   * rather than growing with the frame count.
   *
   * Importing per frame instead cost ~26 KB a frame that was never returned.
   * heapprofd put it in the Mali driver under
   * `RNSkia::MakeGLBackendTexture` → `gles_texture_egl_image_target_texture_common`:
   * every import builds a fresh GL texture around the same buffer, and the
   * driver's per-texture surface data accumulates. Reuse is also what lets
   * Skia keep its own per-texture state across draws.
   *
   * Reusing an image as its buffer is rewritten is correct here, and measured
   * so: the texture samples the buffer, so a cached image shows the new frame.
   */
  const cache = useSharedValue<Record<string, SkImage>>({})

  useFrameCallback(() => {
    'worklet'
    if (ticks) ticks.value += 1
    if (!enabled) return
    try {
      const picked = controller.select(controller.mediaTimeUs())
      if (picked < 0) return // nothing new is due; hold what is shown

      if (debugNoImage?.value) {
        controller.retire(picked)
        return
      }

      const pointer = controller.selectedPointer()
      const key = String(pointer)
      const known = cache.value
      let next = known[key]
      if (!next) {
        next = Skia.Image.MakeImageFromNativeBuffer(pointer)
        known[key] = next
      }
      const previousSlot = slot.value

      image.value = next
      slot.value = picked

      // No dispose: the image is kept for the next time this buffer comes
      // round. Retiring hands the buffer back to the decoder, which is safe
      // because it is no longer the one being drawn.
      if (previousSlot >= 0 && previousSlot !== picked) controller.retire(previousSlot)
    } catch (e) {
      if (error) error.value = String(e).slice(0, 120)
    }
  }, true)

  useEffect(
    () => () => {
      // On the UI thread, because that is where they were created and where
      // Skia may still be reading them.
      const held = cache
      runOnUI(() => {
        'worklet'
        const images = held.value
        for (const key in images) images[key]!.dispose()
        held.value = {}
      })()
    },
    [cache],
  )

  return image
}
