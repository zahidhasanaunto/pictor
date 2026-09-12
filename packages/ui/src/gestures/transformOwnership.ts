import { isSameTransform, type Transform } from '@pictor-sdk/core'

/**
 * Who owns a layer's live transform: the gesture surface, or the document.
 *
 * The surface drives `live*` shared values while a gesture or its settle runs,
 * and the canvas draws them as a delta from the transform the document holds.
 * The handover back to the document is the delicate part, and getting it wrong
 * is visible as a single-frame flash:
 *
 * - release ownership when `dispatch` is *called* and the resync can fire while
 *   the document still holds the old transform, snapping `live` back to it for
 *   one frame;
 * - never release it and an undo or a Cancel cannot reseed `live` at all.
 *
 * So ownership ends when the document actually reports the transform that was
 * committed — not before. Until then `live` is already correct and must be left
 * alone. Pure and synchronous, so the ordering is unit-testable.
 */
export interface OwnershipState {
  /** True while the surface, not the document, decides the transform. */
  owning: boolean
  /** A transform dispatched but not yet observed on the document. */
  pending: Transform | null
  /**
   * What the document held when `pending` was dispatched.
   *
   * Needed to tell "our commit has not landed yet" from "something else
   * changed the document": both merely differ from `pending`, and only the
   * second should reseed.
   */
  previous: Transform | null
}

export const IDLE_OWNERSHIP: OwnershipState = { owning: false, pending: null, previous: null }

/** A gesture or animation takes the transform. */
export function beginOwnership(): OwnershipState {
  return { owning: true, pending: null, previous: null }
}

/**
 * The surface committed `target`.
 *
 * `dispatched` is false when the commit was a no-op — the transform never
 * changed, so no document update is coming and ownership ends immediately.
 */
export function commitOwnership(
  target: Transform,
  dispatched: boolean,
  previous?: Transform,
): OwnershipState {
  return dispatched
    ? { owning: true, pending: target, previous: previous ?? null }
    : IDLE_OWNERSHIP
}

export interface DocumentChange {
  state: OwnershipState
  /** Whether `live*` should be reseeded from the document. */
  reseed: boolean
}

/**
 * The document's transform for this layer changed, or the effect re-ran.
 *
 * Reseeding is for changes the surface did not make — undo, Cancel, a new
 * photo. A change the surface itself dispatched needs no reseed: `live` is
 * already sitting on exactly that value, and rewriting it is what introduces
 * the flash.
 */
export function documentChanged(
  state: OwnershipState,
  committed: Transform | undefined,
): DocumentChange {
  if (!committed) return { state, reseed: false }
  if (state.pending) {
    // our commit landed: `live` is already on it, so hand back without touching
    if (isSameTransform(state.pending, committed)) return { state: IDLE_OWNERSHIP, reseed: false }
    // the document still holds what it did when we dispatched — the update has
    // simply not rendered yet. Reseeding here is the one-frame flash.
    if (state.previous && isSameTransform(state.previous, committed)) {
      return { state, reseed: false }
    }
    // anything else means something outside changed the document first; that
    // wins, and our pending commit is stale
    return { state: IDLE_OWNERSHIP, reseed: true }
  }
  if (state.owning) return { state, reseed: false }
  return { state, reseed: true }
}
