/**
 * What fonts exist, and whether they can be drawn yet — asked, never loaded.
 *
 * ## Why the host owns this
 *
 * Loading a typeface is platform work: files, bundles, network, caches. This
 * package prepares and draws text and has no business acquiring assets, so the
 * catalog is injected exactly as media sources and audio are.
 *
 * ## Why it must be the same registry that preparation uses
 *
 * A catalog assembled from a separate asset list would answer `ready` for a
 * face the renderer cannot draw, and the editor would save an appearance the
 * export does not reproduce. The host is responsible for backing this with the
 * provider text preparation actually consults — `@pictor-sdk/skia`'s font store
 * offers `createFontCatalog` so the correct wiring is also the easy one.
 *
 * ## Identity and labels are different things
 *
 * `id` is what a document stores and what survives being opened on another
 * device. `label` is for a person to read and may be localised or changed. A
 * saved overlay naming a label rather than an id is one that silently becomes a
 * different font when the label moves.
 *
 * @experimental
 */

/** @experimental */
export type FontStatus = 'ready' | 'pending' | 'missing'

/** @experimental */
export interface FontFace {
  /** Stable resource identity. Stored in the document. */
  id: string
  /** What the layout engine is asked for. */
  family: string
  /** What a person reads. Never identity. */
  label: string
  weight?: number
  style?: 'normal' | 'italic'
}

/** @experimental */
export interface FontCatalogSnapshot {
  /**
   * Changes when any face moves between states, or its resource changes.
   *
   * The whole invalidation story hangs off this one number: a draft preview
   * refreshes, and text measurement and raster preparation are re-done, because
   * the revision moved. Without it a face that finished loading would be drawn
   * with the measurements taken before it existed.
   */
  revision: number
  faces: readonly FontFace[]
  status(faceId: string): FontStatus
}

/** @experimental */
export interface FontCatalog {
  snapshot(): FontCatalogSnapshot
  subscribe(listener: () => void): () => void
}

/**
 * The face that is always there.
 *
 * Explicit, and in the catalog like any other, because "the system font" as an
 * implicit fallback is how an unavailable face turns into a saved document that
 * claims a font it never had. Choosing this is a choice; being given it is not.
 *
 * @experimental
 */
export const SYSTEM_FACE: FontFace = {
  id: 'system',
  family: 'System',
  label: 'System',
}

/**
 * Why this face cannot be committed, in words for a person, or `null`.
 *
 * @experimental
 */
export function fontBlockedReason(face: FontFace, status: FontStatus): string | null {
  if (status === 'pending') return `Loading font: ${face.label}`
  if (status === 'missing') return `Font unavailable: ${face.label}`
  return null
}

/**
 * The face a document's stored id refers to, as far as this catalog knows.
 *
 * An id the catalog does not have is **not** remapped. It comes back as a face
 * carrying the id it was given, so the sheet can name it and refuse to save,
 * and the export can refuse to draw it. Substituting something available would
 * turn "this device cannot show your font" into "your font changed".
 *
 * @experimental
 */
export function faceById(
  snapshot: FontCatalogSnapshot,
  faceId: string | undefined,
  fallbackFamily?: string,
): FontFace {
  if (faceId === undefined) return SYSTEM_FACE
  const known = snapshot.faces.find((f) => f.id === faceId)
  if (known) return known
  return { id: faceId, family: fallbackFamily ?? faceId, label: fallbackFamily ?? faceId }
}

/**
 * Does a span's stored family agree with the face its id names?
 *
 * Refused rather than reconciled. A span naming face `x` while storing family
 * `y` renders differently depending on which field a reader trusts, and picking
 * one silently is how the two drift apart permanently. A face the catalog does
 * not know cannot disagree with anything, so it is left to the missing-face
 * path instead.
 *
 * @experimental
 */
export function faceIdentityMismatch(
  snapshot: FontCatalogSnapshot,
  span: { fontId?: string; fontFamily?: string },
): string | null {
  if (span.fontId === undefined || span.fontFamily === undefined) return null
  const face = snapshot.faces.find((f) => f.id === span.fontId)
  if (!face) return null
  if (face.family === span.fontFamily) return null
  return `font ${span.fontId} is family ${face.family}, but the text stores ${span.fontFamily}`
}
