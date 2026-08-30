/* eslint-disable @typescript-eslint/no-wrapper-object-types --
 * React Native's codegen recognises the upper-cased `Object` as its
 * `UnsafeObject` type and rejects the primitive `object`. This file is a
 * codegen spec before it is TypeScript, so the generator's spelling wins.
 */
import { TurboModuleRegistry, type TurboModule } from 'react-native'

/**
 * The native surface. **Internal** until the Pixel 7 measurements validate it.
 *
 * Deliberately not a Promise-based API. Frame acquisition and the audio
 * timestamp are read once per displayed frame, so they are synchronous
 * TurboModule calls — a Promise per frame would put the scheduler between the
 * clock and the picture it is meant to be driving.
 *
 * Pointers cross as **decimal strings**. Codegen has no BigInt, and an
 * `AHardwareBuffer` address does not reliably fit a double; the JS side does
 * `BigInt(pointer)` and hands that to `Skia.Image.MakeImageFromNativeBuffer`.
 */
export interface Spec extends TurboModule {
  /** Open a local file. Returns a handle, or throws with a readable reason. */
  /** `maxImages` sizes the ImageReader pool; 0 means the adapter's default. */
  /** Publishes `__pictorVideoSurface` on the JS runtime. */
  installVideoSurface(): boolean
  media3Prepare(uri: string): boolean
  media3PrepareNoSurface(uri: string): boolean
  media3Rebind(uri: string): boolean
  media3StopKeepingPlayer(): void
  media3Play(): void
  media3Pause(): void
  media3Seek(positionUs: number): void
  media3SetRate(rate: number): void
  media3Retry(): void
  media3Release(): void
  media3State(): Object
  prepare(uri: string, maxImages: number): number
  /** `{ durationUs, width, height, fps, sampleRate, hasAudio, rotation }`. */
  getInfo(handle: number): Object
  play(handle: number): void
  pause(handle: number): void
  /** Target in microseconds. Bumps the generation before returning. */
  seek(handle: number, positionUs: number): void
  setRate(handle: number, rate: number): void
  /**
   * Tell the decoder where the playhead is.
   *
   * Decoding is otherwise unpaced: MediaCodec will run a ten-second file to the
   * end in a fraction of a second, and the ImageReader holds only a handful of
   * buffers, so all but the last few frames are overwritten before JS can take
   * them. The decoder needs the authoritative clock to know when to wait.
   */
  setPosition(handle: number, positionUs: number): void
  /**
   * Isolation stage, for attributing memory growth to one layer.
   *
   * Debug-only. Production always runs the full path; this exists so a leak can
   * be located by bisecting the pipeline rather than guessed at.
   */
  setStage(handle: number, stage: number): void

  /**
   * Install the worklet-safe controller as `global.__pictorVideoController`.
   *
   * JS captures it in a worklet closure and Worklets carries the same C++
   * object into the UI runtime. Returns false if the runtime pointer or the
   * session is unavailable, rather than throwing.
   */
  installController(handle: number): boolean
  /** Explicit. Releases on the decode threads, never from a finalizer. */
  release(handle: number): void

  /**
   * The next decoded frame, or null.
   *
   * The returned buffer is **borrowed** — the native side still owns it, and
   * the caller must pass its `id` back to {@link releaseFrame} exactly once.
   * `{ id, pointer, ptsUs, generation, width, height }`.
   */
  acquireFrame(handle: number): Object | null
  releaseFrame(handle: number, id: number): void

  /**
   * Sample the audio clock and return the frame position, or -1 if not valid.
   *
   * Two numeric calls rather than one object, deliberately. This is read once
   * per displayed frame — 60–80 times a second — and returning a `WritableMap`
   * allocated a native-backed object each time, freed only when the JS wrapper
   * was collected. Native heap climbed steadily under a fast tick loop and the
   * growth tracked tick rate, not decode work.
   *
   * This call takes the snapshot; {@link audioNanoTime} reads the same one.
   * Call them in that order, in the same tick.
   */
  audioFramePosition(handle: number): number
  /** The nanoTime of the snapshot taken by {@link audioFramePosition}. */
  audioNanoTime(handle: number): number

  /** `{ decoded, dropped, late, queued, decodeP50Us, decodeP90Us, … }`. */
  stats(handle: number): Object
}

export default TurboModuleRegistry.get<Spec>('PictorVideo')
