/**
 * Which playlist Media3 is holding, and against which surface.
 *
 * The bug this exists to prevent, in order:
 *
 * 1. The editor opens and builds surface A.
 * 2. The system picker opens. The app backgrounds; A is no longer usable.
 * 3. Two clips are added to the document while the picker is closing.
 * 4. The editor returns and builds surface B.
 * 5. Nothing prepares, because the only thing that ever triggered preparation
 *    was the *playlist changing*, and it changed in step 3 — when there was no
 *    surface to prepare against. `setPlaylist` was refused, the signature was
 *    recorded as applied anyway, and the editor sat there with two clips on the
 *    timeline and a player holding nothing.
 *
 * Two corrections follow from that. Readiness is **level-triggered**: the
 * question is "does the playlist Media3 holds match the document, against the
 * surface that is live *now*", asked whenever either side moves — not "did the
 * playlist just change". And a refusal is **not** recorded as applied, so it is
 * retried rather than remembered as done.
 *
 * A generation is what makes "the surface that is live now" expressible. Without
 * it a caller can only know that *a* surface exists, which cannot distinguish
 * the one it prepared against from the one that replaced it.
 *
 * Pure, so the sequence above is a test rather than a device run.
 *
 * @experimental
 */

/** No surface. Distinct from every real generation, which start at 1. */
export const NO_SURFACE = 0

/** @experimental */
export interface PlaylistSession {
  /** The playlist Media3 is holding, or null if it holds none. */
  appliedSignature: string | null
  /** The surface generation it was prepared against. */
  appliedGeneration: number
  /**
   * A preparation was attempted and refused.
   *
   * Kept so the retry is driven by this rather than by hoping the document
   * changes again. A user who has added their clips will not add them twice.
   */
  pending: boolean
}

/** @experimental */
export function idlePlaylistSession(): PlaylistSession {
  return { appliedSignature: null, appliedGeneration: NO_SURFACE, pending: false }
}

/** What the document and the device currently want. @experimental */
export interface PlaylistIntent {
  /** A stable description of the playlist the document implies. */
  signature: string
  /** The live surface generation, or {@link NO_SURFACE}. */
  generation: number
}

/**
 * Whether to call `setPlaylist` now.
 *
 * @experimental
 */
export function shouldPrepare(session: PlaylistSession, intent: PlaylistIntent): boolean {
  // Nothing to prepare against. Attempting it is the refusal that started all
  // of this, and it would poison the session by recording a signature.
  if (intent.generation === NO_SURFACE) return false
  if (session.pending) return true
  if (session.appliedSignature !== intent.signature) return true
  // The playlist is unchanged but the surface underneath it is not. A player
  // attached to a retired surface decodes, releases frames and reports no
  // error while the live texture receives nothing.
  return session.appliedGeneration !== intent.generation
}

/**
 * Record the outcome.
 *
 * A refusal leaves the session **unchanged except for `pending`**. Recording the
 * signature on failure is precisely the mistake that made the editor wait for an
 * edit that was never going to come.
 *
 * @experimental
 */
export function afterPrepare(
  session: PlaylistSession,
  intent: PlaylistIntent,
  ok: boolean,
): PlaylistSession {
  if (!ok) return { ...session, pending: true }
  return {
    appliedSignature: intent.signature,
    appliedGeneration: intent.generation,
    pending: false,
  }
}

/**
 * The surface went away — backgrounded, replaced, released.
 *
 * The signature is kept: it still describes what Media3 was asked to hold, and
 * the comparison that matters next is against the *generation*, which is now
 * guaranteed to differ from any live one.
 *
 * @experimental
 */
export function retireSurface(session: PlaylistSession): PlaylistSession {
  return { ...session, appliedGeneration: NO_SURFACE, pending: true }
}

/**
 * Whether a callback carrying `generation` is still worth acting on.
 *
 * A screen's teardown routinely runs after the next screen's setup, and an
 * asynchronous surface creation can land after the surface it created has been
 * replaced. Both arrive looking exactly like a valid result.
 *
 * @experimental
 */
export function isCurrentGeneration(generation: number, live: number): boolean {
  return generation !== NO_SURFACE && generation === live
}
