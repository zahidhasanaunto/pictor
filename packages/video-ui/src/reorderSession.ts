import type { VideoStore } from '@pictor-sdk/video-core'

/**
 * One reorder drag, from pick-up to drop.
 *
 * The measured reference applies a reorder **as it happens** — the cards move
 * under the finger and the project follows — yet a completed drag is a single
 * undo entry, and there is no Cancel button anywhere in the modal. Those two
 * facts together are the whole design problem: the edit must be visible
 * immediately, recorded once, and still be abandonable if the gesture never
 * finishes.
 *
 * A history batch does exactly that. `beginBatch` snapshots the order,
 * intermediate `clip/reorder` commands change the project without recording
 * anything, `endBatch` records the difference as one entry, and `cancelBatch`
 * puts the snapshot back. So:
 *
 * - during the drag the project is genuinely reordered, so the cards and the
 *   preview agree with each other rather than the cards leading;
 * - a completed drop is one undo entry, not one per position crossed;
 * - an interrupted drag — a second finger, a phone call, an unmount — restores
 *   the order it started from, because the alternative is a half-finished
 *   rearrangement that the user never asked for and cannot name.
 *
 * **Opening and closing the modal touch history at all.** The sheet is a view,
 * not an edit; only drags are edits. `Done` therefore exits and does nothing
 * else, matching the reference, where leaving cannot be undone because leaving
 * never happened as far as the timeline is concerned.
 *
 * Plain logic over the store rather than a hook, so every ordering can be tested
 * in Node — including the ones a person cannot reliably perform, like unmounting
 * mid-drag.
 *
 * @experimental
 */

/** @experimental */
export interface ReorderSession {
  /** The clip being dragged, or null when nothing is. */
  readonly activeId: string | null
  /**
   * Pick a clip up. Ignored if a drag is already running — a second pointer
   * must not start a second reorder over the top of the first.
   */
  begin(clipId: string): void
  /**
   * Move the dragged clip to `index`, live. Safe to call every frame: a move
   * to where it already is changes nothing and records nothing.
   */
  moveTo(index: number): void
  /** Drop it. Records one undo entry, or none if it did not move. */
  commit(): void
  /** Abandon. Restores the order the drag started from. */
  cancel(): void
}

/** @experimental */
export function createReorderSession(store: VideoStore): ReorderSession {
  let activeId: string | null = null

  return {
    get activeId() {
      return activeId
    },

    begin(clipId) {
      if (activeId !== null) return
      // Only real clips, so a stale id from a card that has been removed cannot
      // open a batch nobody will close.
      if (!store.getState().project.clips.some((clip) => clip.id === clipId)) return
      activeId = clipId
      store.dispatch({ type: 'history/beginBatch' })
    },

    moveTo(index) {
      if (activeId === null) return
      store.dispatch({ type: 'clip/reorder', id: activeId, to: index })
    },

    commit() {
      if (activeId === null) return
      activeId = null
      // Compared by reference against the snapshot, so a drag that ends where
      // it began pushes nothing and undo does not gain a step that does nothing.
      store.dispatch({ type: 'history/endBatch' })
    },

    cancel() {
      if (activeId === null) return
      activeId = null
      store.dispatch({ type: 'history/cancelBatch' })
    },
  }
}
