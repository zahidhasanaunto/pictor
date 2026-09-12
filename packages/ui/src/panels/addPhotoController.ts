import {
  createImageLayers,
  insertImageCommands,
  type Dispatch,
  type InsertableImage,
  type InsertImageOptions,
  type InsertImageTransaction,
} from '@pictor-sdk/core'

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
  /**
   * Whether the host supplied a way to ask at all.
   *
   * **Session-scoped.** Captured when the controller is created, which for the
   * bundled panel means when it mounts. A host that adds `requestImages` while
   * the panel is open sees it unavailable until the tool is reopened — the
   * mount is the session boundary everywhere else in this panel too, and a
   * control that becomes live mid-session is a stranger surprise than one that
   * waits for the next open.
   */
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
 * A dense list of insertable images, or `null` if the result is unusable.
 *
 * Every index is checked with `in` rather than by iterating, because a sparse
 * array **skips its holes**: `new Array(3).every(fn)` is `true`, so a host
 * returning one would pass validation and go on to produce sparse layers and a
 * command list with `undefined` in it — dispatching `history/beginBatch` and
 * then failing part-way, leaving a batch open.
 *
 * Copied into a dense array before anything is constructed, so nothing
 * downstream has to think about holes again.
 */
function toDenseImages(value: unknown): InsertableImage[] | null {
  if (!Array.isArray(value)) return null
  const dense: InsertableImage[] = []
  for (let index = 0; index < value.length; index++) {
    if (!(index in value)) return null
    const entry = value[index]
    if (!isInsertable(entry)) return null
    dense.push(entry)
  }
  return dense
}

/** A command the reducer could actually accept. */
function isDispatchable(command: unknown): boolean {
  return (
    typeof command === 'object' &&
    command !== null &&
    typeof (command as { type?: unknown }).type === 'string'
  )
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
        // Disposal is checked *first*, before the result is even looked at.
        // Once the panel is gone the user has moved on, so nothing that comes
        // back matters — not a success, not a malformed result, and not an
        // error worth interrupting them about.
        if (disposed) return
        // Cancellation. Not an error, and nothing to do.
        if (result === null || result === undefined) return

        const images = toDenseImages(result)
        if (!images) {
          onError?.(new InvalidImageResultError())
          return
        }
        if (images.length === 0) return

        // Everything is built and checked before the *first* dispatch, so a
        // problem discovered late cannot leave a `beginBatch` open with no
        // matching end.
        const layers = createImageLayers(images, insert)
        const commands = insertImageCommands(layers, insert)
        if (!commands.every(isDispatchable)) {
          onError?.(new InvalidImageResultError())
          return
        }

        for (const command of commands) dispatch(command)
        // Only the last — the topmost photo, and the one the user ends up
        // looking at. Selecting all of them would invite a bulk edit that is
        // not designed.
        const last = layers[layers.length - 1]
        if (last) select([last.id])
      } catch (error) {
        // Same rule as a late success: after disposal, silence.
        if (!disposed) onError?.(error)
      } finally {
        // Cleared even after a failure, so reopening — or simply pressing
        // again — can try once more.
        pending = false
      }
    },
  }
}
