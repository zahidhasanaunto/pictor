/**
 * The codegen spec for the iOS adapter's native module.
 *
 * A generator input before it is TypeScript: every signature here is read by
 * React Native's codegen to emit the Objective-C protocol the implementation
 * must satisfy, so **changing anything in this file requires `pod install`
 * before the next build will link**. Two builds have been spent discovering
 * that — one where a return type changed from `void` to `number` and came back
 * `undefined`, one where a method gained a parameter and threw
 * `Exception in HostFunction: <unknown>`.
 *
 * Everything crosses as a string or a number for the same reason: the
 * blocking-synchronous methods a synchronous contract needs cannot take richer
 * types, so structured arguments are JSON.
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
   * `{ uri, sourceInUs, sourceOutUs, speed }` in timeline order. `background`
   * is `#rrggbb` for what shows where a clip does not fill the frame — the
   * project's own background; a reel wants black. Returns a JSON string with
   * the handle and the composition's own duration, or an error.
   */
  /**
   * Build a composition from `{ clips, background, audio }` as JSON.
   *
   * One object rather than a parameter each: every change to this module's
   * signature costs a `pod install` before the next build will link, and three
   * of those have already been spent learning that. `audio` is the compiled
   * mix program's spans — the single answer to what is audible when, covering
   * clip sound and music together.
   */
  openComposition(spec: string): string

  /** Release everything held for a handle. Idempotent. */
  close(handle: string): void

  play(handle: string): void
  pause(handle: string): void
  /** Seek in composition time. Asynchronous underneath. */
  seek(handle: string, timeUs: number): void

  /**
   * The newest frame: a retained pixel buffer, and what is known about it.
   *
   * Returns JSON `{ buffer, clockUs, generation, fresh, seeking, outstanding,
   * ended }`.
   *
   * ## There is no frame timestamp here, and that is not an omission
   *
   * An earlier version returned `frameTimeUs` from
   * `copyPixelBufferForItemTime:itemTimeForDisplay:`, believing the out
   * parameter to be the returned frame's own presentation time. It is not: it
   * came back as exactly the requested item time every time — 1 499 000,
   * 2 499 000 — never quantised to a frame boundary, which a real presentation
   * time would be. A caller comparing it against what it asked for was
   * comparing a number to itself, so it always agreed, and a picture from
   * before a seek passed as though it had landed. Measured on the device: the
   * module said 1 500 000 while the pixels were from 300 000.
   *
   * A `CVPixelBuffer` carries no presentation time, so with this API the
   * frame's own time is not available at all. What is available, and what a
   * caller actually needs:
   *
   * - `fresh` — the output has a *new* buffer for this instant, rather than
   *   answering again with the last one it decoded.
   * - `seeking` — a seek has been asked for and AVFoundation has not yet said
   *   it finished. The only trustworthy signal that a position has landed.
   * - `clockUs` — where the transport is, which is what was asked for.
   * - `generation` — bumped by every seek and by closing.
   * - `outstanding` — handed-out buffers not yet given back.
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

  /**
   * Export the open composition.
   *
   * Returns `{ ok, exportId, path }` or `{ ok: false, error }`. Asynchronous by
   * nature, so progress is polled rather than awaited: a promise that resolved
   * at the end would give a caller nothing to show for the whole encode, and
   * nothing to cancel.
   *
   * The exported picture comes from the *same* composition and video
   * composition the preview is playing, so the two cannot disagree about a
   * trim, a rate or an orientation.
   *
   * `spec` is JSON — `{ path?, scale?, fps? }` — rather than parameters,
   * because every change to this module's signature costs a `pod install`
   * before the next build will link. An empty `path` means a unique file in the
   * app's temporary directory.
   */
  startExport(handle: string, spec: string): string

  /**
   * `{ state, progress, error, path, bytes }` — `waiting`, `exporting`,
   * `completed`, `failed`, `cancelled` or `unknown`.
   *
   * `error` carries the failure *reason* and code as well as its description:
   * `localizedDescription` alone is "The operation could not be completed",
   * which sends a caller nowhere. `bytes` is the output file's current size —
   * the signal that tells a slow segment apart from a dead encoder when
   * `progress` has not moved.
   */
  exportStatus(exportId: string): string

  cancelExport(exportId: string): void

  /**
   * Write one overlay raster to a working file, and return its path.
   *
   * Base64 because a blocking-synchronous TurboModule method cannot take an
   * `ArrayBuffer`, and the sink contract this serves is synchronous — the
   * rasteriser returns a descriptor naming the file it just wrote. The cost is
   * a third again in string size for the moment it crosses; the alternative,
   * an array of a million numbers, is far worse.
   *
   * Returns the path, or an empty string if it could not be written.
   */
  stageRaster(base64: string, name: string): string

  /** Discard a staged raster. Idempotent. */
  removeRaster(file: string): void

  /**
   * Begin decoding one still frame. Returns a token.
   *
   * A token API rather than a promise, for the same reason the Android adapter
   * uses one: a timeline strip that scrolls fast abandons far more frames than
   * it shows, and a promise that cannot be cancelled decodes a screenful of
   * pictures nobody will ever see.
   */
  thumbnailRequest(uri: string, sourceTimeUs: number, widthPx: number): number

  /** The JPEG for a token as base64, or `null` while it is still decoding. */
  thumbnailTake(token: number): string | null

  /** Abandon a request. Idempotent, and safe after the frame has been taken. */
  thumbnailCancel(token: number): void

  /** Release everything held for one source. */
  thumbnailRelease(uri: string): void

  /**
   * Open `uri` and report its audio, as the JSON an `AudioProbe` is made of.
   *
   * Never throws for an unreadable file: a pick that cannot be read is an
   * answer, not an exception.
   */
  probeAudioSource(uri: string): string

  /**
   * Copy a picked source into app-owned durable storage.
   *
   * A file handed over by a picker can live somewhere the app loses access to —
   * an inbox that is swept, a security-scoped URL that expires with the picker.
   * A project referring to one would open today and fail tomorrow with nothing
   * to point at.
   */
  ingestManagedSource(uri: string): string

  /** Drop a managed source by token. `{ removed }`. */
  releaseManagedSource(token: string): string

  /**
   * Forget an export. `keepOutput` is honoured only for one that completed —
   * a cancelled or failed export never leaves a partial file that could be
   * mistaken for a result.
   */
  disposeExport(exportId: string, keepOutput: boolean): void
}

export default TurboModuleRegistry.get<Spec>('PictorVideoIos')
