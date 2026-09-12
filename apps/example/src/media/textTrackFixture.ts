import {
  createVideoClip,
  createVideoProject,
  type VideoOverlay,
  type VideoProject,
} from '@pictor-sdk/video-core'
import { createTextOverlay } from '@pictor-sdk/video-text'
import { FIXTURE_CLIPS, SPANS } from './textTrackSpans'

/**
 * The text-track fixture document.
 *
 * Split from the screen so it can be asserted in Node: the screen imports
 * React Native, which the test runner cannot parse, and the arrangement is the
 * part worth testing. A gate that ran against a document arranged differently
 * from its description would report on cases nobody checked.
 */

/** The fixture document. Exported so a test can assert the arrangement. */
export function createTextTrackFixture(): VideoProject {
  const base = createVideoProject({ size: { width: 1080, height: 1920 } })
  const clips = FIXTURE_CLIPS.map((f) =>
    createVideoClip(
      'video',
      { kind: 'uri', uri: f.uri },
      { duration: f.durationUs as never, size: { width: 1080, height: 1920 } },
    ),
  )
  /*
    Built through the library's own constructor, never assembled here.

    A host acquires media; it does not construct or place layers. Hand-writing
    an overlay literal in the example would make this file a second, quieter
    implementation of what `createTextOverlay` already decides — the default
    span, the identity transform, the minimum duration — and the two would drift
    the first time any of those changed.
  */
  const overlays: VideoOverlay[] = SPANS.map((s) => ({
    ...createTextOverlay({
      text: s.text,
      start: s.start,
      durationUs: s.duration,
      // The guaranteed face: this fixture is about timing, and a font that
      // might not resolve would make every gate ambiguous.
      span: { fontId: 'system', fontFamily: 'System', fontSize: 0.06, fontWeight: 700 },
    }),
    // A stable id, so a gate can name the overlay it is talking about across
    // runs. The only field this file decides.
    id: `text_${s.id}`,
  }))
  return { ...base, clips, overlays }
}
