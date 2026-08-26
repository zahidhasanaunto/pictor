import { createId } from './id'
import {
  type EditorDocument,
  type EditorProfile,
  type ImageLayerData,
  type Layer,
  type Size,
  IDENTITY,
} from './types'
import { cropFitScale } from './crop'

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
  const layer: Layer = {
    id: createId(),
    type: 'image',
    transform: {
      ...IDENTITY,
      scale: intrinsic
        ? cropFitScale(intrinsic, profile.canvas, profile.interaction?.crop?.fit ?? 'cover')
        : 1,
    },
    opacity: 1,
    blendMode: 'normal',
    data,
  }
  return createDocument({ size: profile.canvas, layers: [layer] })
}
