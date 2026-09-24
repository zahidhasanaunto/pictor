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
   * The newest frame: a retained pixel buffer, and when it is *for*.
   *
   * Returns JSON `{ buffer, frameTimeUs, clockUs, generation, ended }`.
   *
   * - `buffer` is a pointer the Skia image factory understands, or 0 when no
   *   new frame is ready.
   * - `frameTimeUs` is the **output frame's own presentation time** in
   *   composition time — where it sits on the timeline the clips were laid out
   *   on, so it maps directly onto Pictor's project time. `-1` when the output
   *   could not say.
   * - `clockUs` is what the player was asked for, which is a different number:
   *   the clock moves on while the output is still answering with the last
   *   decoded frame, and during a seek it is the requested position rather than
   *   the one on screen. Both are returned so a caller can tell them apart
   *   instead of assuming they agree.
   * - `generation` is bumped by every seek and by closing, so a frame produced
   *   before a seek can be recognised after it.
   * - `outstanding` is how many handed-out buffers have not been given back.
   *
   * The buffer is retained for the caller and released by {@link releaseFrame}.
   */
  pullFrame(handle: string): string

  /**
   * Release a buffer once it has finished being drawn.
   *
   * Deliberately not tied to the next pull: "the next pull means the previous
   * image is no longer in use" is an assumption about a renderer this package
   * does not control, and one that would fail as a torn frame under load rather
   * than as an error.
   *
   * Synchronous, and returns the remaining outstanding count. As an
   * asynchronous method it was queued while a synchronous read ran ahead of it,
   * and the unchanged count looked exactly like a release that had not worked.
   */
  releaseFrame(handle: string, buffer: number): number

  /** How many handed-out buffers have not been given back. */
  outstandingFrames(handle: string): number

  /** Where the player is now, in composition time. */
  currentTimeUs(handle: string): number
}

export default TurboModuleRegistry.get<Spec>('PictorVideoIos')
