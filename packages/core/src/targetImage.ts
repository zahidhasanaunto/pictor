import { type EditorDocument, type Layer } from './types'

/**
 * Which image a panel edits.
 *
 * With one photo the answer was always "the only one", and the panels asked for
 * *the first image layer*. Once a Story can hold several, that quietly keeps
 * editing the base while the user has a different photo selected — so the
 * target has to follow the selection.
 *
 * The resolution runs **once, when a panel session opens**, and the id it
 * produces is pinned for that session. Re-resolving per render would let a
 * selection change mid-drag redirect the next slider movement to a different
 * photo, which is the one failure mode worth engineering against here: an edit
 * silently landing on the wrong image is worse than an edit that does nothing.
 *
 * @experimental
 */

/**
 * Whether a layer can be the target of an image panel.
 *
 * @experimental
 */
export function isEditableImageTarget(layer: Layer | undefined): layer is Layer {
  return !!layer && layer.type === 'image' && !layer.locked && !layer.hidden
}

/**
 * The base photo: the bottom-most image layer.
 *
 * Also the fallback target, and what `useBaseImageLayer` has always returned.
 *
 * @experimental
 */
export function baseImageLayer(doc: EditorDocument): Layer | undefined {
  return doc.layers.find((l) => l.type === 'image')
}

/**
 * The image a panel opened against this selection should edit.
 *
 * - a selected, editable image → that image;
 * - anything else selected — text, a sticker, a locked or hidden image, a
 *   deleted id, nothing at all → the base photo.
 *
 * With several images selected it picks the **topmost**, deliberately and
 * singly: bulk editing is not designed yet, and applying one slider to several
 * photos by accident is exactly the surprise this whole resolution exists to
 * prevent. Topmost because that is the one the user sees on top, and the one
 * hit-testing would have chosen.
 *
 * @experimental
 */
export function resolveTargetImageLayer(
  doc: EditorDocument,
  selection: readonly string[],
): Layer | undefined {
  const selected = new Set(selection)
  for (let i = doc.layers.length - 1; i >= 0; i--) {
    const layer = doc.layers[i]!
    if (selected.has(layer.id) && isEditableImageTarget(layer)) return layer
  }
  return baseImageLayer(doc)
}

/**
 * The pinned target, re-read from the document, or `undefined` if it can no
 * longer be edited.
 *
 * Deleted, locked or hidden mid-session all return `undefined` rather than
 * falling back — falling back *here* would be the silent redirect the pinning
 * exists to prevent. A panel showing this state disables its controls.
 *
 * @experimental
 */
export function pinnedTargetImageLayer(
  doc: EditorDocument,
  targetId: string | null,
): Layer | undefined {
  if (!targetId) return undefined
  const layer = doc.layers.find((l) => l.id === targetId)
  return isEditableImageTarget(layer) ? layer : undefined
}
