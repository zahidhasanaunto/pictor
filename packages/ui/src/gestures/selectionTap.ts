/**
 * Resolve whether a tap should open the selected layer for editing.
 *
 * A tap has two jobs. The first one selects the layer under the finger; a tap
 * on a layer that was already selected opens it for editing. The selection is
 * snapshotted when the gesture begins, before the pan's grab selects the layer,
 * otherwise every first tap would look like a second one.
 *
 * @experimental
 */
export interface SelectionTapHit {
  id: string
  locked?: boolean
}

export function selectedLayerTapId(
  hit: SelectionTapHit | null,
  wasSelectedAtStart: boolean,
): string | null {
  if (!hit || hit.locked || !wasSelectedAtStart) return null
  return hit.id
}
