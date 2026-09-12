import {
  createAudioItem,
  createVideoClip,
  createVideoProject,
  type AudioItem,
  type VideoProject,
} from '@pictor-sdk/video-core'
import { MUSIC_CLIPS, MUSIC_SPANS } from './musicAcceptanceSpans'

/**
 * The Music acceptance document.
 *
 * Built through the library's own constructors, because a host acquires media
 * and does not assemble layers. The arrangement is described and asserted in
 * `musicAcceptanceSpans.ts`.
 *
 * ## Why these sources are not managed copies
 *
 * A picked file is copied into app-owned storage before it may enter a project,
 * and the project persists that copy — see `ManagedSources.kt`. These are
 * bundled fixtures addressed by `android.resource://`, which is part of the
 * APK: it cannot expire, cannot be reclaimed with the cache, and needs no copy.
 * The durability rule is about references a picker hands over, and there is no
 * picker here.
 */
export function createMusicAcceptanceProject(): VideoProject {
  const base = createVideoProject({ size: { width: 1080, height: 1920 } })

  const clips = MUSIC_CLIPS.map((c) =>
    createVideoClip(
      'video',
      { kind: 'uri', uri: c.uri },
      {
        duration: c.durationUs as never,
        size: { width: 1080, height: 1920 },
        // Declared, never omitted: absent reads as "audible" to the mix.
        hasAudio: c.hasAudio,
      },
      /*
        A stable id, like a persisted project has.

        `createVideoClip` generates one when none is given, so a fixture rebuilt
        on every mount produced fresh clip ids each launch — and clip ids are
        span ids in the compiled mix program, so the preview cache key changed
        every time and the mix was re-encoded from scratch. A real project is
        loaded from storage with its ids intact; the fixture has to model that
        or it measures a case that cannot happen.
      */
      { id: `clip_${c.key}`, speed: c.speed },
    ),
  )

  const audio: AudioItem[] = MUSIC_SPANS.map((s) =>
    createAudioItem(
      'music',
      { kind: 'uri', uri: s.uri },
      { duration: s.sourceDurationUs as never, hasAudio: true },
      {
        // Stable ids, so a gate can name the sound it is talking about across
        // runs and across a save and reopen.
        id: `music_${s.key}`,
        start: s.start as never,
        sourceIn: s.sourceIn as never,
        sourceOut: s.sourceOut as never,
        gain: s.gain,
        fadeIn: s.fadeIn as never,
        fadeOut: s.fadeOut as never,
      },
    ),
  )

  return { ...base, clips, audio }
}
