/* eslint-disable @typescript-eslint/no-wrapper-object-types --
 * React Native's codegen recognises the upper-cased `Object` as its
 * `UnsafeObject` type and rejects the primitive `object`. This file is a
 * codegen spec before it is TypeScript, so the generator's spelling wins.
 */
import { TurboModuleRegistry, type TurboModule } from 'react-native'

/**
 * The iOS decoder's native surface. **Internal** until the API stabilises.
 *
 * Numbers, strings and plain objects only. `AVPlayer`, `AVMutableComposition`,
 * `CVPixelBuffer` and every other AVFoundation type stops at the Objective-C++
 * side of this boundary.
 *
 * ## Why a composition rather than three players
 *
 * A reel is several trimmed, possibly sped-up clips in order, and AVFoundation
 * already has the object for that: `AVMutableComposition`. One player, one
 * clock, and the seam between two clips is the framework's problem rather than
 * a synchronisation dance between transports. It is also what makes "which clip
 * is on screen" answerable — the player's current time *is* the timeline
 * position, so a frame and its position come back together.
 *
 * That is the thing `Skia.Video` could not do: `JsiVideo::nextImage` computes a
 * frame's presentation time in C++ and discards it at the JavaScript boundary,
 * so a preview can show a picture but cannot say which one.
 */
export interface Spec extends TurboModule {
  /**
   * Build a composition and open it.
   *
   * `clipsJson` is what `video-core` compiled: an array of
   * `{ uri, sourceInUs, sourceOutUs, speed }` in timeline order. Returns a JSON
   * string with the handle and the composition's own duration, or an error.
   */
  openComposition(clipsJson: string): string

  /** Release everything held for a handle. Idempotent. */
  close(handle: string): void

  play(handle: string): void
  pause(handle: string): void
  /** Seek in composition time. Asynchronous underneath. */
  seek(handle: string, timeUs: number): void

  /**
   * The newest frame, as a retained pixel buffer and the time it is for.
   *
   * Returns a JSON string: `{ buffer, timeUs, ended }`, where `buffer` is a
   * pointer the Skia image factory understands, or 0 when no new frame is
   * ready. **The buffer is retained for the caller**; the next `pullFrame` on
   * the same handle releases the previous one, so a caller that stops pulling
   * leaks exactly one frame and no more.
   */
  pullFrame(handle: string): string

  /** Where the player is now, in composition time. */
  currentTimeUs(handle: string): number
}

export default TurboModuleRegistry.get<Spec>('PictorVideoIos')
