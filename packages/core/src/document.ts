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
 * image layer. `intrinsic` may be omitted when unknown at creation time —
 * the renderer patches it via `layer/patchData` once the asset resolves.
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
