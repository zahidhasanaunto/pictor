/**
 * Imported images, one per native buffer, with an explicit lifetime.
 *
 * Kept out of the hook so the rules can be tested in Node instead of inferred
 * from a device: what the cache may hold, when an entry is reused, and that
 * every image is disposed exactly once.
 *
 * Every function is a worklet — the cache is only ever read or written from the
 * UI runtime, on the same thread as the draw.
 *
 * @experimental
 */

/** The part of `SkImage` this needs, so the rules can be tested without Skia. */
export interface Disposable {
  dispose(): void
}

/** Images held for one player session, and whether it has been torn down. */
export interface FrameCache<T extends Disposable> {
  /**
   * Which player session these images belong to.
   *
   * Buffer addresses are recycled, and a new session can be handed an address
   * the previous one used. Without this the cache would return an image
   * pointing at another source's buffer.
   */
  session: number
  images: Record<string, T>
  /** Set by [disposeAll]. A closed cache never hands out or takes an image. */
  closed: boolean
}

/** An empty cache belonging to `session`. */
export function createFrameCache<T extends Disposable>(session: number): FrameCache<T> {
  'worklet'
  return { session, images: {}, closed: false }
}

/** How many images are held. Bounded by the buffer pool, not by frames shown. */
export function cacheSize<T extends Disposable>(cache: FrameCache<T>): number {
  'worklet'
  return Object.keys(cache.images).length
}

/**
 * The image for `key`, importing it once.
 *
 * A different `session` empties the cache first, disposing what it held: an
 * address from a previous session names a buffer this session does not own.
 *
 * Returns `null` once the cache is closed, so a frame callback that fires
 * during teardown cannot resurrect it and leave an image nobody disposes.
 */
export function imageFor<T extends Disposable>(
  cache: FrameCache<T>,
  session: number,
  key: string,
  make: () => T,
): T | null {
  'worklet'
  if (cache.closed) return null
  if (cache.session !== session) {
    disposeEntries(cache)
    cache.session = session
  }
  const existing = cache.images[key]
  if (existing) return existing
  const made = make()
  cache.images[key] = made
  return made
}

/** Dispose everything held, leaving the cache usable. */
function disposeEntries<T extends Disposable>(cache: FrameCache<T>): number {
  'worklet'
  const images = cache.images
  let n = 0
  for (const key in images) {
    images[key]!.dispose()
    n += 1
  }
  cache.images = {}
  return n
}

/**
 * Dispose everything and close the cache. Returns how many were disposed.
 *
 * Idempotent: calling it again disposes nothing. Teardown can be requested
 * more than once — an unmount racing an explicit shutdown — and an image must
 * not be disposed twice.
 */
export function disposeAll<T extends Disposable>(cache: FrameCache<T>): number {
  'worklet'
  if (cache.closed) return 0
  const n = disposeEntries(cache)
  cache.closed = true
  return n
}
