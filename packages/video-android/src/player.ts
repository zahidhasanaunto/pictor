/**
 * Reaching the native adapter.
 *
 * This file used to hold `AndroidVideoPlayer`: a full player over `MediaExtractor`,
 * `MediaCodec`, `AudioTrack` and an `ImageReader` pool of `AHardwareBuffer`s.
 * That path reached one-frame synchronisation and is gone. Media3's ExoPlayer
 * rendering into the persistent external-OES `SurfaceTexture` replaced it, for
 * the reasons in `docs/research/media3-mapping.md` — codec pacing, buffer
 * ownership, async-flush races and per-device workarounds are ExoPlayer's
 * problem to have already solved, not Pictor's to solve again.
 *
 * What remains is the module accessor and the one call that is not playback:
 * publishing the presentation surface.
 *
 * @experimental
 */
import Native from './NativePictorVideo'

/** @experimental */
export const AndroidVideoPlayer = {
  /**
   * Publish the presentation surface host object on the JS runtime.
   *
   * It is captured into a worklet closure from there; the UI runtime has its
   * own global and does not see this one.
   */
  installVideoSurface(): boolean {
    return requireNative().installVideoSurface()
  },
}

export function requireNative() {
  if (!Native) {
    throw new Error(
      '@pictor-sdk/video-android: the native module is not installed. It is Android-only and requires minSdkVersion 29.',
    )
  }
  return Native
}
