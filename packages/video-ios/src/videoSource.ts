import type { SkImage } from '@shopify/react-native-skia'
import type { Micros } from '@pictor-sdk/video-core'

/**
 * One open iOS video source: frames, and the transport that produces them.
 *
 * ## What is underneath, and why
 *
 * `Skia.Video` — React Native Skia's own decoder, which on Apple platforms is
 * `AVPlayer` with an `AVPlayerItemVideoOutput` producing Metal-compatible BGRA
 * pixel buffers. Two reasons it is the starting point rather than a native
 * module of ours:
 *
 * - It hands back an `SkImage`, which is exactly what
 *   `VideoFrameSource.image` in `@pictor-sdk/video-skia` wants. The whole
 *   shared composition path — scene resolution, overlays, text, export
 *   rasters — accepts an iOS frame with no new drawing code and no second
 *   interpreter of a project.
 * - Skia is already a peer dependency, so a preview costs this package no
 *   native build at all.
 *
 * ## What it cannot do, stated before anything is built on it
 *
 * `nextImage()` computes the frame's presentation time in C++ and **discards
 * it at the JavaScript boundary** — `JsiVideo::nextImage` returns the image
 * alone. So this package cannot yet say *which* source time a frame is, only
 * that it is the newest one the player has. Enough for a preview; not enough to
 * prove a composition shows the right clip at a boundary, which is what slice 2
 * has to demonstrate. When that bites, the fix belongs here — a decoder of our
 * own behind this same interface — not in a host working around it.
 *
 * `seek` is also `AVPlayer`'s asynchronous seek: the next pull may still be the
 * old frame. {@link IosVideoSource.seek} records what was asked for so a caller
 * can at least tell "not settled yet" from "settled wrong".
 */

/** Rotation the container asks for, in degrees clockwise. *
 * @experimental
 */
export type VideoRotation = 0 | 90 | 180 | 270

/** The bits of `Skia.Video` this package uses. Narrow, so it can be faked. *
 * @experimental
 */
export interface SkiaVideoLike {
  duration(): number
  framerate(): number
  nextImage(): SkImage | null
  seek(timeMs: number): void
  rotation(): VideoRotation
  size(): { width: number; height: number }
  play(): void
  pause(): void
  setVolume(volume: number): void
}

/** @experimental */
export interface IosVideoSource {
  /**
   * The decoder itself, for the frame loop.
   *
   * Exposed because the UI runtime can only call worklets and JSI host
   * objects: a worklet that called this wrapper's `nextFrame` aborted with
   * `TypeError: Object is not a function`. Everything else here is
   * JavaScript-side control and stays wrapped.
   */
  readonly native: SkiaVideoLike
  /** Source length. */
  readonly durationUs: Micros
  /** Frames per second the container declares, or 0 when it does not. */
  readonly fps: number
  /** Stored size, before rotation is applied. */
  readonly size: { width: number; height: number }
  readonly rotation: VideoRotation
  /**
   * The newest decoded frame, or `null` when none is ready.
   *
   * `null` is not "ended": `copyPixelBufferForItemTime:` returns nothing when
   * no *new* buffer exists for the player's current time, which is the ordinary
   * state between frames and while a seek settles. A caller keeps the last
   * frame it had rather than blanking the screen.
   */
  nextFrame(): SkImage | null
  play(): void
  pause(): void
  /** Ask for a position. Asynchronous underneath; see {@link pendingSeekUs}. */
  seek(timeUs: Micros): void
  /** The last position asked for, or null when nothing has been requested. */
  readonly pendingSeekUs: Micros | null
  setVolume(volume: number): void
  /** Stop the transport. The source is unusable afterwards. */
  dispose(): void
}

/** Microseconds to the milliseconds Skia's seek takes. *
 * @experimental
 */
export function msFromUs(us: Micros): number {
  return us / 1000
}

/**
 * `Skia.Video.duration()` to Pictor's integer microseconds.
 *
 * **Milliseconds, not seconds.** `RNSkAppleVideo` stores
 * `CMTimeGetSeconds(time) * 1000` and says so in a comment; the JavaScript type
 * says only `number`. Reading it as seconds made a six-second clip report a
 * six-thousand-second timeline, and nothing in the types or the tests could
 * have caught that — the first device run did, on the readout.
 *
 * @experimental
 */
export function usFromMillis(ms: number): Micros {
  // Rounded, not truncated: a 6.0 s asset reported as 5999.999 ms must not
  // become a timeline a microsecond short, which accumulates into a dropped
  // frame across a playlist.
  return Math.round(ms * 1000)
}

/**
 * Wrap an opened `Skia.Video` as a Pictor source.
 *
 * Takes the already-opened object rather than a URL so this stays testable and
 * so the caller owns the `Skia.Video(url)` call, which is asynchronous on some
 * platforms and synchronous on others.
 *
 * @experimental
 */
export function wrapSkiaVideo(video: SkiaVideoLike): IosVideoSource {
  const size = video.size()
  let disposed = false
  /*
    Opened paused, at the beginning.

    `RNSkAppleVideo::setupPlayer` ends with `play()`, so a source is already
    running the moment it exists and nobody has said so. A preview that mounted,
    waited seven seconds and then took a screenshot found the same picture every
    time: the six-second clip had played to its end before anything was asked of
    it, and `[AVPlayer play]` on an ended item does nothing — which reads
    exactly like "playback is broken" while seeking still works.
  
    Pictor's contract is that a source does not play until it is told to, so the
    adapter normalises the transport here rather than leaving every consumer to
    discover it.
  */
  video.pause()
  video.seek(0)
  let pending: Micros | null = 0

  return {
    native: video,
    durationUs: usFromMillis(video.duration()),
    fps: video.framerate(),
    size,
    rotation: video.rotation(),
    nextFrame() {
      if (disposed) return null
      return video.nextImage()
    },
    play() {
      if (!disposed) video.play()
    },
    pause() {
      if (!disposed) video.pause()
    },
    seek(timeUs: Micros) {
      if (disposed) return
      pending = timeUs
      video.seek(msFromUs(timeUs))
    },
    get pendingSeekUs() {
      return pending
    },
    setVolume(volume: number) {
      if (!disposed) video.setVolume(volume)
    },
    dispose() {
      if (disposed) return
      disposed = true
      // Pausing is the only teardown `Skia.Video` offers; the host object is
      // released when the last JS reference goes. Leaving it playing would keep
      // an AVPlayer decoding behind a screen nobody is looking at.
      video.pause()
    },
  }
}
