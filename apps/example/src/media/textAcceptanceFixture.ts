import {
  createVideoClip,
  createVideoProject,
  type VideoOverlay,
  type VideoProject,
} from '@pictor-sdk/video-core'
import { createTextOverlay, placeOverlay, withDecoration } from '@pictor-sdk/video-text'
import { ACCEPTANCE_CLIPS, ACCEPTANCE_SPANS } from './textAcceptanceSpans'

/**
 * The Text acceptance document.
 *
 * Built through the library's own constructors — `createVideoClip`,
 * `createTextOverlay`, `withDecoration` — because a host acquires media and does
 * not construct or place layers. Assembling overlay literals here would be a
 * second, quieter implementation of what those functions decide, and the two
 * would drift the first time a default changed.
 *
 * The arrangement is described and asserted in `textAcceptanceSpans.ts`.
 */
export function createTextAcceptanceProject(): VideoProject {
  const base = createVideoProject({ size: { width: 1080, height: 1920 } })

  const clips = ACCEPTANCE_CLIPS.map((c) =>
    createVideoClip(
      'video',
      { kind: 'uri', uri: c.uri },
      /*
        `hasAudio` declared, never omitted. An undeclared field means "audible"
        to the mix compiler, and a video-only source declared audible fails the
        export at encoding with nothing to point at.
      */
      { duration: c.durationUs as never, size: { width: 1080, height: 1920 }, hasAudio: c.hasAudio },
      // Mixed speeds: a clip's timeline length is its source length over its
      // speed, and every seam in this document depends on that being applied.
      { speed: c.speed },
    ),
  )

  const overlays: VideoOverlay[] = ACCEPTANCE_SPANS.map((s) => {
    const created = createTextOverlay({
      text: s.text,
      start: s.start as never,
      durationUs: s.duration as never,
      align: s.align,
      maxWidth: s.maxWidth,
      span: {
        // The guaranteed production face. The pending and missing refusals are
        // exercised separately, with the diagnostics faces.
        fontId: 'system',
        fontFamily: 'System',
        fontSize: s.fontSize,
        fontWeight: s.fontWeight,
        color: s.color,
      },
    })
    // `withDecoration` returns a patch to merge, not a replacement overlay.
    const patch =
      s.decoration === 'stroke'
        ? withDecoration(created, { stroke: { color: '#3a1d00', width: 0.006 } })
        : withDecoration(created, {
            fill: { color: '#00000099', radius: 0.012, padding: 0.02, mode: 'perLine' },
            shadow: { color: '#000000cc', blur: 0.01, dx: 0.004, dy: 0.006 },
          })
    return {
      ...created,
      ...patch,
      // Placement through the library's own helper, like the decoration above:
      // a host that assembled the field itself would be deciding placement.
      ...placeOverlay(created, s.place),
      // Stable ids, so a gate can name the overlay it is talking about across
      // runs and across a save/reopen. The only field this file decides.
      id: `text_${s.key}`,
    }
  })

  return { ...base, clips, overlays }
}
