import { createVideoId } from './id'
import { type JsonValue } from './json'
import { MICROS_PER_SECOND, type Micros } from './time'
import { VIDEO_IDENTITY, type AudioItem, type MediaMetadata, type MediaSource, type VideoClip, type VideoOverlay, type VideoProject } from './types'

/**
 * Constructing projects and the items that go in them.
 *
 * Factories rather than literals, so every item starts valid: a caller cannot
 * forget an opacity or leave a transform undefined, and every default lives in
 * one place instead of being repeated at each call site.
 *
 * @experimental
 */

/** The schema version this build writes. */
export const VIDEO_SCHEMA_VERSION = 2

/** How long a photo shows for when the caller does not say. */
export const DEFAULT_PHOTO_MICROS: Micros = 3 * MICROS_PER_SECOND

/** A 1080×1920 vertical project at 30fps — the Reels shape. */
export function createVideoProject(init: Partial<VideoProject> = {}): VideoProject {
  return {
    id: init.id ?? createVideoId('proj'),
    size: init.size ?? { width: 1080, height: 1920 },
    fps: init.fps ?? 30,
    background: init.background ?? { kind: 'color', color: '#000000' },
    clips: init.clips ?? [],
    overlays: init.overlays ?? [],
    audio: init.audio ?? [],
    schemaVersion: init.schemaVersion ?? VIDEO_SCHEMA_VERSION,
    ...(init.durationPolicy !== undefined ? { durationPolicy: init.durationPolicy } : {}),
    ...(init.meta !== undefined ? { meta: init.meta } : {}),
  }
}

/**
 * A clip covering a source's full length.
 *
 * A photo has no source duration, so it gets {@link DEFAULT_PHOTO_MICROS} —
 * `sourceOut` then means "how long to show it" rather than a point in a source.
 */
export function createVideoClip(
  kind: VideoClip['kind'],
  source: MediaSource,
  metadata: MediaMetadata = {},
  init: Partial<Omit<VideoClip, 'kind' | 'source' | 'metadata'>> = {},
): VideoClip {
  const full = kind === 'photo' ? DEFAULT_PHOTO_MICROS : (metadata.duration ?? 0)
  return {
    id: init.id ?? createVideoId('clip'),
    kind,
    source,
    metadata,
    sourceIn: init.sourceIn ?? 0,
    sourceOut: init.sourceOut ?? full,
    speed: init.speed ?? 1,
    transform: init.transform ?? { ...VIDEO_IDENTITY },
    opacity: init.opacity ?? 1,
    ...(init.muted !== undefined ? { muted: init.muted } : {}),
    ...(init.meta !== undefined ? { meta: init.meta } : {}),
  }
}

/** A timed overlay. `data` is opaque here and belongs to whatever renders it. */
export function createVideoOverlay(
  type: VideoOverlay['type'],
  start: Micros,
  duration: Micros,
  data: JsonValue,
  init: Partial<Omit<VideoOverlay, 'type' | 'start' | 'duration' | 'data'>> = {},
): VideoOverlay {
  return {
    id: init.id ?? createVideoId('ov'),
    type,
    start,
    duration,
    transform: init.transform ?? { ...VIDEO_IDENTITY },
    opacity: init.opacity ?? 1,
    data,
  }
}

/** A sound on the timeline, covering its source's full length by default. */
export function createAudioItem(
  kind: AudioItem['kind'],
  source: MediaSource,
  metadata: MediaMetadata = {},
  init: Partial<Omit<AudioItem, 'kind' | 'source' | 'metadata'>> = {},
): AudioItem {
  return {
    id: init.id ?? createVideoId('aud'),
    kind,
    source,
    metadata,
    start: init.start ?? 0,
    sourceIn: init.sourceIn ?? 0,
    sourceOut: init.sourceOut ?? (metadata.duration ?? 0),
    gain: init.gain ?? 1,
    ...(init.fadeIn !== undefined ? { fadeIn: init.fadeIn } : {}),
    ...(init.fadeOut !== undefined ? { fadeOut: init.fadeOut } : {}),
  }
}
