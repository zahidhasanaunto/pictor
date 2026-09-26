import type { SkImage } from '@shopify/react-native-skia'
import { useEffect } from 'react'
import {
  useFrameCallback,
  useSharedValue,
  type SharedValue,
} from 'react-native-reanimated'
import type { SkiaVideoLike } from './videoSource'

/**
 * The newest decoded frame, on the runtime that can actually draw it.
 *
 * ## Two things this had to learn on the device
 *
 * **A frame pulled on the JavaScript thread draws as nothing.** The first
 * attempt used `requestAnimationFrame` and React state: 1355 buffers pulled,
 * two misses, every `SkImage` reporting a correct 270×480 — and a black canvas.
 * A control rectangle in the same `<Canvas>` rendered, which is how the image
 * was identified as the problem rather than the canvas. A Skia canvas renders
 * on the UI runtime and an image from the wrong side of that boundary is
 * silently undrawable.
 *
 * **The worklet must hold the decoder itself, not a wrapper around it.** Moving
 * the pull into a worklet that called `IosVideoSource.nextFrame()` aborted the
 * process with `TypeError: Object is not a function`. The UI runtime can only
 * call worklets and JSI host objects; `nextFrame` is an ordinary JavaScript
 * closure, and capturing it is capturing something uncallable there.
 * `Skia.Video` *is* a host object, so the worklet takes that directly and
 * `IosVideoSource` keeps the JavaScript-side controls — play, pause, seek,
 * dispose — where they are already fine.
 *
 * That split is not incidental. It says which side of the boundary each part of
 * an iOS backend has to live on, and any decoder that replaces `Skia.Video`
 * later has to be a host object for the same reason.
 *
 * ## Ownership
 *
 * Each pull replaces the previous frame and disposes it: a frame is one
 * `CVPixelBuffer` wrapped for Skia, and keeping a six-second clip's worth alive
 * is a hundred and eighty of them. The last frame is deliberately not disposed
 * here — the canvas may still be drawing it — and goes with the shared value.
 */
export interface IosVideoFrames {
  /** The newest frame, on the UI runtime. Pass straight to `<Image image=…>`. */
  frame: SharedValue<SkImage | null>
  /**
   * Pulls that returned a buffer, and pulls that did not.
   *
   * Liveness, not frame identity: `copyPixelBufferForItemTime:` answers for the
   * player's *current* time, so a paused transport keeps returning the same
   * picture and `pulls` still climbs. What it rules out is a loop that has
   * stopped — which looks exactly like a working preview holding one frame.
   */
  pulls: SharedValue<number>
  misses: SharedValue<number>
}

/** @experimental */
export function useIosVideoFrame(
  /** The `Skia.Video` host object. A wrapper cannot be used here — see above. */
  video: SkiaVideoLike | null,
): IosVideoFrames {
  const frame = useSharedValue<SkImage | null>(null)
  const pulls = useSharedValue(0)
  const misses = useSharedValue(0)

  const callback = useFrameCallback(() => {
    'worklet'
    if (video === null) return
    const next = video.nextImage()
    // `null` is the ordinary state between frames and while a seek settles, so
    // the previous frame stays on screen rather than blanking.
    if (next === null) {
      misses.value += 1
      return
    }
    pulls.value += 1
    const previous = frame.value
    frame.value = next
    previous?.dispose()
  }, false)

  useEffect(() => {
    callback.setActive(video !== null)
    return () => callback.setActive(false)
  }, [callback, video])

  return { frame, pulls, misses }
}
