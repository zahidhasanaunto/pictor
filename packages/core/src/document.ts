import { createId } from './id'
import {
  type EditorDocument,
  type EditorProfile,
  type ImageLayerData,
  type Layer,
  type Size,
  type Transform,
  IDENTITY,
} from './types'
import { cropFitScale } from './crop'
import { initialMediaTransform, mediaConfigFromProfile } from './storyMedia'

/** Bumps come with a migration + test, always (IMPLEMENTATION.md). */
export const SCHEMA_VERSION = 1

/** A new empty document. `size` is the export resolution and is required. */
export function createDocument(init: Partial<EditorDocument> & { size: Size }): EditorDocument {
  return {
    id: init.id ?? createId('doc'),
    size: init.size,
    background: init.background ?? { kind: 'color', color: '#000000' },
    layers: init.layers ?? [],
    schemaVersion: init.schemaVersion ?? SCHEMA_VERSION,
    ...(init.meta !== undefined ? { meta: init.meta } : {}),
  }
}

/**
 * Convenience: a document sized to the profile canvas containing a single
 * image layer.
 *
 * `intrinsic` may be omitted when the size is unknown at creation time, which
 * is normal for a remote URL; it is then stored as `0 x 0`. Nothing backfills
 * it — the document is never mutated as a side effect of decoding, because
 * that would push an unexplained entry onto the undo stack. `intrinsic` is
 * therefore a hint only. The renderer draws with the decoded image's real
 * size, and anything computing geometry from it should do the same via
 * `preferResolvedSize`/`useResolvedImageSize` in `@pictor-sdk/skia`. Pass a real
 * size when the host knows it, so the first frame is laid out correctly.
 */
export function createDocumentFromSource(
  profile: EditorProfile,
  source: unknown,
  intrinsic?: Size,
): EditorDocument {
  const data: ImageLayerData = {
    source,
    intrinsic: intrinsic ?? { width: 0, height: 0 },
    color: { adjustments: {} },
  }
  // A profile with a media block places its base photo by the media fit —
  // Story wants fit-to-width. Profiles without one keep the crop-tool fit, so
  // Post documents are created exactly as before.
  const media = profile.interaction?.media
  const transform: Transform = intrinsic
    ? media
      ? initialMediaTransform(intrinsic, profile.canvas, mediaConfigFromProfile(media))
      : {
          ...IDENTITY,
          scale: cropFitScale(intrinsic, profile.canvas, profile.interaction?.crop?.fit ?? 'cover'),
        }
    : { ...IDENTITY }
  const layer: Layer = {
    id: createId(),
    type: 'image',
    transform,
    opacity: 1,
    blendMode: 'normal',
    data,
  }
  return createDocument({ size: profile.canvas, layers: [layer] })
}
