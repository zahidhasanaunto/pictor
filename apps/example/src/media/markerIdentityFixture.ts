import { createVideoClip, createVideoProject, type VideoProject } from '@pictor-sdk/video-core'

/**
 * One clip, at 2x, whose every frame says which frame it is.
 *
 * ## Why this fixture exists
 *
 * The 2x clip is the one that fails — 29 to 31 wrong output instants of about
 * 89, run after run, while the 1x and 0.5x clips came back clean. Every
 * attribution of those instants so far has rested on `SurfaceTexture`
 * timestamps, and on this device those are `System.nanoTime()` values: about
 * 175,110,822,173 us, or forty-eight hours of uptime. The evidence could not
 * separate a frame acquired wrongly from a frame chosen wrongly, and a fix
 * aimed at promotion on that evidence changed nothing.
 *
 * So the identity moves into the picture. `scripts/make-marker-clip.mjs`
 * generates `raw/markerclip.mp4` — 180 frames at 30 fps, each carrying its own
 * index as a band of blocks encoded by `@pictor-sdk/video-core`'s
 * `encodeFrameMarker` — and the probe reads that band back out of the ring slot
 * and out of the picture handed to composition. Which frame was shown is then a
 * fact about pixels rather than an inference from the association under test.
 *
 * ## Why it is isolated
 *
 * One clip, no music, no seams. The acceptance project's failure could be the
 * 2x rate, the seam before it, or the audio it is synchronised against; a
 * single clip at 2x answers only the rate question, which is the one the trace
 * points at. It is also generated rather than recorded, so it carries no
 * content and can be rebuilt byte for byte.
 *
 * At 2x, 6 seconds of source occupies 3 seconds of timeline, and at the
 * preview's 30 fps that is about 90 output instants — at each of which the
 * shared rule names one of the 180 source frames and skips the other.
 */

/** The generated clip, as `ffprobe` reports it. */
export const MARKER_CLIP = {
  uri: 'android.resource://dev.pictor.example/raw/markerclip',
  durationUs: 6_000_000,
  fps: 30,
  frames: 180,
  speed: 2,
  width: 540,
  height: 960,
} as const

/** Where the clip lands once its speed is applied. */
export const MARKER_TIMELINE_END_US = MARKER_CLIP.durationUs / MARKER_CLIP.speed

/** @see MARKER_CLIP */
export function createMarkerIdentityProject(): VideoProject {
  const base = createVideoProject({ size: { width: 1080, height: 1920 } })
  const clip = createVideoClip(
    'video',
    { kind: 'uri', uri: MARKER_CLIP.uri },
    {
      duration: MARKER_CLIP.durationUs as never,
      size: { width: MARKER_CLIP.width, height: MARKER_CLIP.height },
      // Generated without an audio track, and the document has to say so: an
      // omitted flag reads as "audible" and fails the mix at encoding.
      hasAudio: false,
    },
    // A stable id, so the preview mix key is stable across mounts and the mix
    // is not re-encoded on every launch.
    { id: 'clip_marker', speed: MARKER_CLIP.speed },
  )
  return { ...base, clips: [clip] }
}
