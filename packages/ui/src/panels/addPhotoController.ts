import {
  createImageLayers,
  insertImageCommands,
  type Dispatch,
  type InsertableImage,
  type InsertImageOptions,
  type InsertImageTransaction,
} from '@pictor/core'

/**
 * Acquiring photos from the host, then inserting them.
 *
 * Deliberately **not** a React component. Acquisition is asynchronous and has
 * to survive a re-render, refuse a second request while one is in flight, and
 * do nothing at all if the panel is gone by the time the host answers — none of
 * which is expressible as render logic, and all of which is worth testing
 * without mounting anything.
 *
 * Acquisition is also kept separate from insertion so a host that wants neither
 * this controller nor the default panel can call `createImageLayers` and
 * `insertImageCommands` directly.
 *
 * @experimental
 */

export interface AddPhotoControllerOptions {
  /**
   * Supplied by the host. Resolving `null` or `[]` means the user cancelled,
   * which must add nothing — no command, no selection change, no history entry.
   */
  requestImages?: () => Promise<readonly InsertableImage[] | null>
  dispatch: Dispatch
  select: (ids: string[]) => void
  /** Anything the host's picker throws, or a result that is not usable. */
  onError?: (error: unknown) => void
  /** Presentation and transaction options forwarded to the core helpers. */
  insert?: InsertImageOptions & InsertImageTransaction
}

/**
 * A live add-photo session.
 *
 * @experimental
 */
export interface AddPhotoController {
  /** Ask the host for photos and insert whatever comes back. */
  request: () => Promise<void>
  /** True while a request is in flight; a second press is ignored. */
  isPending: () => boolean
  /** Whether the host supplied a way to ask at all. */
  isAvailable: () => boolean
  /** Called when the panel unmounts: a late result is then discarded. */
  dispose: () => void
}

/** An entry the library can actually insert. */
function isInsertable(value: unknown): value is InsertableImage {
  if (typeof value !== 'object' || value === null) return false
  const source = (value as { source?: unknown }).source
  // `source` is deliberately `unknown` in the document model — a URI, a
  // `{ uri }`, a Metro asset id — so the only thing worth asserting is that the
  // host gave us *something* to resolve.
  return source !== undefined && source !== null && source !== ''
}

/**
 * The host resolved with something that is not a list of insertable images.
 *
 * Reported rather than coerced: guessing at a malformed result would insert
 * layers the host did not mean to add.
 *
 * @experimental
 */
export class InvalidImageResultError extends Error {
  constructor() {
    super('requestImages resolved with something that is not a list of images')
    this.name = 'InvalidImageResultError'
  }
}

/**
 * Wire a host's picker to the core insertion helpers.
 *
 * Acquisition stays separate from insertion, so a host that wants neither this
 * controller nor the default panel can call `createImageLayers` and
 * `insertImageCommands` itself.
 *
 * @experimental
 */
export function createAddPhotoController({
  requestImages,
  dispatch,
  select,
  onError,
  insert,
}: AddPhotoControllerOptions): AddPhotoController {
  let pending = false
  let disposed = false

  return {
    isPending: () => pending,
    isAvailable: () => typeof requestImages === 'function',
    dispose: () => {
      disposed = true
    },
    async request() {
      // A second press while the picker is open must not open a second picker,
      // and must not ask the host twice for one intent.
      if (!requestImages || pending || disposed) return
      pending = true
      try {
        const result = await requestImages()
        // Cancellation. Not an error, and nothing to do.
        if (result === null || result === undefined) return
        if (!Array.isArray(result)) {
          onError?.(new InvalidImageResultError())
          return
        }
        if (result.length === 0) return
        if (!result.every(isInsertable)) {
          onError?.(new InvalidImageResultError())
          return
        }
        // The panel is gone; the user has moved on, so mutating the document
        // now would be a surprise arriving out of nowhere.
        if (disposed) return

        const layers = createImageLayers(result, insert)
        for (const command of insertImageCommands(layers, insert)) dispatch(command)
        // Only the last — the topmost photo, and the one the user ends up
        // looking at. Selecting all of them would invite a bulk edit that is
        // not designed.
        const last = layers[layers.length - 1]
        if (last) select([last.id])
      } catch (error) {
        onError?.(error)
      } finally {
        // Cleared even after a failure, so reopening — or simply pressing
        // again — can try once more.
        pending = false
      }
    },
  }
}
