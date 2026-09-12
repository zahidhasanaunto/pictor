import {
  pinnedTargetImageLayer,
  resolveTargetImageLayer,
  useEditor,
  type Layer,
} from '@pictor-sdk/core'
import { useRef } from 'react'

/**
 * The image an open panel edits, **pinned for the whole session**.
 *
 * Resolved once, from the selection at the moment the panel mounts, and then
 * held by id. `ToolPanelHost` mounts a fresh panel per tool activation, so a
 * mount *is* a session, and closing and reopening resolves again.
 *
 * The pinning is the point. Re-resolving each render would let a selection
 * change mid-drag redirect the next slider movement to a different photo — an
 * edit landing silently on the wrong image, which is worse than an edit that
 * does nothing. So when the target is deleted, locked or hidden mid-session
 * this returns `null` and the panel disables its controls; it never quietly
 * falls back to the base.
 *
 * `useBaseImageLayer` is unchanged and still means *the base photo*. Use it
 * where a capability is genuinely base-only — Story media layout, the derived
 * background — rather than by inertia.
 *
 * @experimental
 */
export function useTargetImageLayer(): Layer | null {
  const { document, selection } = useEditor()
  const pinned = useRef<string | null>(null)

  // Resolved on the first render of this mount and never again. A ref rather
  // than an effect: an effect would leave the first render targeting nothing,
  // and a panel that renders once with no target flashes disabled controls.
  if (pinned.current === null) {
    pinned.current = resolveTargetImageLayer(document, selection)?.id ?? null
  }

  return pinnedTargetImageLayer(document, pinned.current) ?? null
}
