import {
  ANIMATED_MAX_FRAMES,
  ANIMATED_RASTER_BUDGET_BYTES,
  validateAnimatedFrameSchedule,
  type AnimatedFrameSchedule,
  type Micros,
} from '@pictor-sdk/video-core'
import type { SkData, SkImage } from '@shopify/react-native-skia'

/**
 * The one Skia animated-image decoder for both the still editor and video
 * export.
 *
 * It lives in `@pictor-sdk/skia` because that is the package both paths already
 * share and because the Skia dependency is already here. `video-skia` consumes
 * the decoded frames structurally; it does not own a second decoder.
 *
 * Decoding is eager. A GIF is at most 120 frames and its decoded pixels are
 * budget-checked before any frame is copied, so random preview access never has
 * to decode backwards through a stream API that only moves forward.
 *
 * @experimental
 */

/** A fully decoded animation and the schedule that indexes it. @experimental */
export interface DecodedAnimatedImage {
  schedule: AnimatedFrameSchedule
  frames: readonly SkImage[]
  /** Intrinsic pixel size of every frame. */
  width: number
  height: number
}

/** The subset of Skia's animated-image object the decoder uses. @experimental */
export interface NativeAnimatedImage {
  getFrameCount(): number
  getCurrentFrame(): SkImage | null
  currentFrameDuration(): number
  decodeNextFrame(): number
  dispose(): void
}

/** The subset of `Skia.AnimatedImage` a host injects. @experimental */
export interface AnimatedImageFactoryLike {
  MakeAnimatedImageFromEncoded(data: SkData): NativeAnimatedImage | null
}

/** @experimental */
export type AnimatedDecodeResult =
  | { status: 'ready'; decoded: DecodedAnimatedImage }
  | { status: 'invalid'; reason: string }
  | { status: 'cancelled' }

/** @experimental */
export interface SkiaAnimatedDecoder {
  decode(data: SkData): AnimatedDecodeResult
}

/** Release every frame exactly once. Safe to call twice. @experimental */
export function releaseDecodedAnimatedImage(decoded: DecodedAnimatedImage): void {
  for (const frame of decoded.frames) {
    try {
      frame.dispose()
    } catch {
      // Ownership is released once even if native already disposed it.
    }
  }
}

/**
 * Build the production decoder over `Skia.AnimatedImage`.
 *
 * The factory is injected rather than imported so this package can be tested
 * without a native Skia runtime. The app passes `Skia.AnimatedImage`.
 *
 * @experimental
 */
export function createSkiaAnimatedDecoder(
  factory: AnimatedImageFactoryLike,
  isCancelled?: () => boolean,
): SkiaAnimatedDecoder {
  return {
    decode(data: SkData): AnimatedDecodeResult {
      const animated = factory.MakeAnimatedImageFromEncoded(data)
      if (!animated) return { status: 'invalid', reason: 'Skia could not decode this image' }

      const frames: SkImage[] = []
      try {
        const frameCount = animated.getFrameCount()
        if (frameCount <= 0) return { status: 'invalid', reason: 'the image has no frames' }
        if (frameCount > ANIMATED_MAX_FRAMES) {
          return {
            status: 'invalid',
            reason: `animated image has ${frameCount} frames, over the ${ANIMATED_MAX_FRAMES}-frame limit`,
          }
        }

        const first = animated.getCurrentFrame()
        if (!first) return { status: 'invalid', reason: 'the first frame could not be decoded' }
        const width = first.width()
        const height = first.height()
        if (frameCount * width * height * 4 > ANIMATED_RASTER_BUDGET_BYTES) {
          return {
            status: 'invalid',
            reason: `decoded frames would exceed the ${ANIMATED_RASTER_BUDGET_BYTES}-byte budget`,
          }
        }

        const durations: number[] = []
        for (let index = 0; index < frameCount; index += 1) {
          if (isCancelled?.() === true) {
            disposeFrames(frames)
            return { status: 'cancelled' }
          }
          if (index > 0) {
            const next = animated.decodeNextFrame()
            if (next < 0) {
              return { status: 'invalid', reason: `frame ${index} could not be decoded` }
            }
          }
          const frame = animated.getCurrentFrame()
          if (!frame) return { status: 'invalid', reason: `frame ${index} could not be read` }
          frames.push(frame)
          const milliseconds = animated.currentFrameDuration()
          const rawUs = Number.isFinite(milliseconds) ? Math.round(milliseconds * 1000) : 0
          durations.push(rawUs < 20_000 ? 100_000 : rawUs)
        }

        const result = validateAnimatedFrameSchedule({
          width,
          height,
          frameCount: durations.length,
          frameDurationsUs: durations as Micros[],
          loopDurationUs: durations.reduce((sum, value) => sum + value, 0) as Micros,
        })
        if (result.status === 'invalid') {
          disposeFrames(frames)
          return { status: 'invalid', reason: result.reason }
        }
        return {
          status: 'ready',
          decoded: { schedule: result.schedule, frames, width, height },
        }
      } catch (error) {
        disposeFrames(frames)
        return { status: 'invalid', reason: `decoding failed: ${String(error)}` }
      } finally {
        animated.dispose()
      }
    },
  }
}

function disposeFrames(frames: readonly SkImage[]): void {
  for (const frame of frames) {
    try {
      frame.dispose()
    } catch {
      // Best effort on a failure path; the original error is what matters.
    }
  }
}
