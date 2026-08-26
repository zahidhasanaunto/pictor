/**
 * Preview-only interaction state selection.
 *
 * Kept generic and Skia-free so the export guarantee below is unit-testable in
 * plain Node, without a Skia runtime.
 */

/**
 * The preview transform that applies to one layer, if any.
 *
 * Export must never see transient interaction state (invariant 1), so this
 * returns nothing at all when `isExport` — the exclusion lives in one place
 * and is directly testable.
 */
export function previewTransformFor<T extends { layerId: string }>(
  previews: readonly T[] | undefined,
  layerId: string,
  isExport: boolean,
): T | undefined {
  if (isExport) return undefined
  return previews?.find((item) => item.layerId === layerId)
}
