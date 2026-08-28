import {
  createAudioItem,
  createVideoClip,
  createVideoOverlay,
  createVideoProject,
  MICROS_PER_SECOND,
  type AudioItem,
  type Micros,
  type VideoClip,
  type VideoOverlay,
  type VideoProject,
} from '../src'

export const SEC = MICROS_PER_SECOND

/** A video clip of a known length, with a stable id. */
export function clip(id: string, durationSeconds: number, over: Partial<VideoClip> = {}): VideoClip {
  const duration = durationSeconds * SEC
  return createVideoClip('video', `file:///${id}.mp4`, { duration, size: { width: 1920, height: 1080 }, fps: 30 }, {
    id,
    ...over,
  })
}

export function photo(id: string, over: Partial<VideoClip> = {}): VideoClip {
  return createVideoClip('photo', `file:///${id}.jpg`, { size: { width: 1200, height: 1600 } }, { id, ...over })
}

export function overlay(id: string, start: Micros, duration: Micros, over: Partial<VideoOverlay> = {}): VideoOverlay {
  return createVideoOverlay('text', start, duration, { text: id }, { id, ...over })
}

export function audio(id: string, start: Micros, durationSeconds: number, over: Partial<AudioItem> = {}): AudioItem {
  const duration = durationSeconds * SEC
  return createAudioItem('music', `file:///${id}.m4a`, { duration }, { id, start, sourceOut: duration, ...over })
}

/** A project with the given items and a fixed id, so tests compare cleanly. */
export function project(over: Partial<VideoProject> = {}): VideoProject {
  return createVideoProject({ id: 'proj', ...over })
}
