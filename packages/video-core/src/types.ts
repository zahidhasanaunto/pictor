/**
 * @pictor-sdk/video-core — the timeline contract.
 *
 * Pure TypeScript. No React Native, no Skia, no native code: this must run and
 * be fully testable in plain Node, so a host can build, validate and serialize
 * a project on a server as readily as on a phone.
 *
 * Two rules run through every shape here. **Spatial values are normalized 0..1**
 * against the canvas, exactly as the image document does, so one project
 * renders identically at preview scale and at export scale. **Time is integer
 * microseconds**, never seconds — see `./time`.
 */
import { type JsonObject, type JsonValue } from './json'
import { type Micros } from './time'

/** Width and height in pixels. Only the canvas has these. */
export interface Size {
  width: number
  height: number
}

/**
 * Placement on the canvas, in normalized units.
 *
 * Deliberately the same shape and meaning as the image editor's `Transform`,
 * so a host that knows one knows the other — but declared separately rather
 * than imported, because `@pictor-sdk/video-core` must not depend on
 * `@pictor-sdk/core`.
 */
export interface VideoTransform {
  /** Centre, 0..1 of the canvas. */
  x: number
  y: number
  /** Multiplier on the item's natural size. */
  scale: number
  /** Radians. */
  rotation: number
  flipX?: boolean
  flipY?: boolean
}

/** A centred, unrotated, unscaled transform — what every new item starts with. */
export const VIDEO_IDENTITY: VideoTransform = { x: 0.5, y: 0.5, scale: 1, rotation: 0 }

/**
 * A **serializable descriptor** for something the host can decode.
 *
 * Opaque to this package — a URI, a `{ uri }`, an asset id and a content
 * identifier are all valid, and which of them is meaningful is the host's
 * business, not the timeline's. But it must round-trip: a project is persisted
 * by `JSON.stringify`, and a native decoder handle put here would be silently
 * replaced by `{}` on save and be a dead reference on load.
 *
 * A host holding platform handles keeps them in its own table keyed by this
 * descriptor. See `./json` for the reasoning.
 */
export type MediaSource = JsonValue

/**
 * What the host learned by decoding a source.
 *
 * Supplied to the timeline rather than discovered by it — decoding needs native
 * code, and this package has none.
 */
export interface MediaMetadata {
  /** Full source duration. A still photo has none. */
  duration?: Micros
  /** Natural pixel size, for aspect and fit. */
  size?: Size
  /** Frames per second, when the source has frames. */
  fps?: number
  /** Whether the source carries an audio stream worth playing. */
  hasAudio?: boolean
}

// ─────────────────────────────────────────────────────────────
// Clips — the primary sequence
// ─────────────────────────────────────────────────────────────

/**
 * One item in the primary sequence: a piece of video, or a photo shown for a
 * chosen duration.
 *
 * A clip stores its **window into the source** (`sourceIn`/`sourceOut`) rather
 * than its position on the timeline. Position is implied by order and by the
 * durations of everything before it, which is what makes trimming and
 * reordering ripple correctly without rewriting every later clip.
 */
export interface VideoClip {
  id: string
  kind: 'video' | 'photo'
  source: MediaSource
  metadata: MediaMetadata
  /**
   * The window taken from the source, in source time.
   *
   * For a photo there is no source time, so `sourceIn` is 0 and `sourceOut` is
   * the chosen on-screen duration — the field means "how long to show it".
   */
  sourceIn: Micros
  sourceOut: Micros
  /**
   * Playback rate. 1 is normal, 2 is twice as fast, 0.5 is half.
   *
   * Stored rather than baked into the trim so the original window survives a
   * speed change, and so a host can show "2×" instead of a shortened clip.
   */
  speed: number
  /** Placement on the canvas. */
  transform: VideoTransform
  opacity: number
  /** Whether this clip's own audio is heard. */
  muted?: boolean
  /** Free-form, for a host or a plugin. Never interpreted here, but persisted. */
  meta?: JsonObject
}

// ─────────────────────────────────────────────────────────────
// Overlays — timed visuals above the sequence
// ─────────────────────────────────────────────────────────────

/**
 * A visual placed over the sequence for a stretch of timeline time.
 *
 * Unlike a clip, an overlay stores an absolute `start` on the timeline: it is
 * pinned to a moment, not to a position in a sequence, so trimming a clip
 * beneath it does not drag it along.
 */
export interface VideoOverlay {
  id: string
  /**
   * Deliberately `string` rather than a closed union — the image editor's layer
   * types are open for the same reason, so a host can add its own and have it
   * round-trip untouched.
   */
  type: 'text' | 'image' | 'sticker' | (string & {})
  /** When it appears, on the timeline. */
  start: Micros
  /** How long it stays. */
  duration: Micros
  transform: VideoTransform
  opacity: number
  /** Opaque payload, interpreted by whatever renders this overlay type. */
  data: JsonValue
}

// ─────────────────────────────────────────────────────────────
// Audio
// ─────────────────────────────────────────────────────────────

/**
 * A sound placed on the timeline: music, a voice-over, or an effect.
 *
 * Licensed catalogs, transcription and text-to-speech are host integrations —
 * this package models *when a sound plays and how loud*, not where it came from.
 */
export interface AudioItem {
  id: string
  kind: 'music' | 'voice' | 'effect'
  source: MediaSource
  metadata: MediaMetadata
  /** When it starts, on the timeline. */
  start: Micros
  /** The window taken from the source. */
  sourceIn: Micros
  sourceOut: Micros
  /** 0..1. */
  gain: number
  /** Fades, in timeline time. */
  fadeIn?: Micros
  fadeOut?: Micros
}

// ─────────────────────────────────────────────────────────────
// The project
// ─────────────────────────────────────────────────────────────

/**
 * A whole video project — serializable, and the only thing that is.
 *
 * Deliberately parallel to `EditorDocument`: `size` is the *export* resolution,
 * everything spatial is normalized against it, and nothing here knows about
 * pixels on screen, playback or the decoder.
 */
export interface VideoProject {
  id: string
  /** Export resolution. Preview derives from this. */
  size: Size
  /**
   * The nominal frame rate for display and frame-stepping.
   *
   * Advisory: timeline positions are microseconds and do not depend on it.
   */
  fps: number
  background: { kind: 'color'; color: string } | { kind: 'transparent' }
  /** The primary sequence, in playback order. */
  clips: VideoClip[]
  /** Timed visuals above the sequence. */
  overlays: VideoOverlay[]
  /** Timed sounds. */
  audio: AudioItem[]
  /**
   * What decides where the project ends. Absent means {@link DEFAULT_DURATION_POLICY}.
   */
  durationPolicy?: DurationPolicy
  schemaVersion: number
  meta?: JsonObject
}

/**
 * What the end of a project means when a sound or an overlay outlasts the clips.
 *
 * - `'sequence'` — the primary clip sequence is authoritative, and anything
 *   timed past its end is trimmed to it. This is how a Reels-style composer
 *   behaves: adding a three-minute song to a ten-second cut does not produce
 *   two minutes and fifty seconds of black.
 * - `'extend'` — the project runs until the last item of any kind ends, so a
 *   voice-over that outlasts the footage is preserved.
 *
 * Modelled explicitly rather than baked into the duration function, because
 * both behaviours are wanted and neither is a bug.
 */
export type DurationPolicy = 'sequence' | 'extend'

// ─────────────────────────────────────────────────────────────
// Commands — the only way to mutate a project
// ─────────────────────────────────────────────────────────────

/**
 * Closed on purpose, exactly like the image editor's.
 *
 * A plugin never adds a branch; it carries its own state in an overlay's
 * `data` or an item's `meta` and updates it through the declared patch
 * commands. One reducer is what keeps history, serialization and any future
 * collaboration tractable.
 */
export type VideoCommand =
  // clips
  | { type: 'clip/add'; clip: VideoClip; at?: number }
  | { type: 'clip/remove'; id: string }
  | { type: 'clip/reorder'; id: string; to: number }
  | { type: 'clip/replace'; id: string; source: MediaSource; metadata: MediaMetadata }
  | { type: 'clip/trim'; id: string; sourceIn?: Micros; sourceOut?: Micros }
  | { type: 'clip/split'; id: string; at: Micros; newId?: string }
  | { type: 'clip/patch'; id: string; patch: Partial<Omit<VideoClip, 'id' | 'kind'>> }
  // overlays
  | { type: 'overlay/add'; overlay: VideoOverlay; at?: number }
  | { type: 'overlay/remove'; id: string }
  | { type: 'overlay/move'; id: string; start: Micros }
  | { type: 'overlay/trim'; id: string; start?: Micros; duration?: Micros }
  | { type: 'overlay/patch'; id: string; patch: Partial<Omit<VideoOverlay, 'id' | 'type'>> }
  // audio
  | { type: 'audio/add'; item: AudioItem; at?: number }
  | { type: 'audio/remove'; id: string }
  | { type: 'audio/move'; id: string; start: Micros }
  | { type: 'audio/trim'; id: string; sourceIn?: Micros; sourceOut?: Micros }
  | { type: 'audio/patch'; id: string; patch: Partial<Omit<AudioItem, 'id' | 'kind'>> }
  // project
  | { type: 'project/patch'; patch: Partial<Pick<VideoProject, 'size' | 'fps' | 'background' | 'durationPolicy' | 'meta'>> }
  // history
  /**
   * Replace the whole project and make it the starting point.
   *
   * Not an edit: the past and the future are cleared, so there is nothing to
   * undo back to. It exists for the one moment a document comes into being —
   * a host handing the editor the clips a person just picked — which is a
   * different act from editing what is already there.
   *
   * Opening an editor used to be undoable, because intake dispatched one
   * `clip/add` per clip. Undo immediately after opening then walked back into
   * a document holding some of the chosen clips and not others: a state the
   * person never asked for and could not have reached by editing. Establishing
   * the document in one step removes both that history entry and the moment
   * where a partially filled project is visible.
   *
   * Later additions and removals are ordinary edits and stay undoable.
   */
  | { type: 'history/establish'; project: VideoProject }
  | { type: 'history/undo' }
  | { type: 'history/redo' }
  | { type: 'history/beginBatch'; label?: string }
  | { type: 'history/endBatch' }
  | { type: 'history/cancelBatch' }

/** Applies a video command. The only way to change a project. */
export type VideoDispatch = (command: VideoCommand) => void
