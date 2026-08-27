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

/**
 * The selection that should be drawn as chrome, if any.
 *
 * Two independent reasons to draw nothing, kept together so neither can be
 * forgotten at a call site:
 *
 * - **Export.** Chrome is transient interaction state and must never reach the
 *   exported pixels (invariant 1), exactly as for preview transforms above.
 * - **The profile opted out.** `interaction.layers.selectionChrome: false` — as
 *   the Story profile sets — means this editor draws no handles at all, because
 *   its direct-manipulation model has no selected-then-act step.
 *
 * A profile that says nothing gets chrome, which is why the Post editor shows
 * it: `POST_PROFILE` has no `interaction.layers` block.
 */
export function selectionForChrome(
  selection: readonly string[] | undefined,
  showSelectionChrome: boolean,
  isExport: boolean,
): readonly string[] | undefined {
  if (isExport || !showSelectionChrome) return undefined
  return selection && selection.length > 0 ? selection : undefined
}
