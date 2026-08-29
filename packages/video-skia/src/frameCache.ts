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

/**
 * The UI runtime's caches, one per presentation lane incarnation.
 *
 * On the runtime's global rather than in a module, because a module value
 * captured by a worklet is *copied* into the runtime per worklet — each mount
 * would get its own cache and re-import every buffer, which is the entire cost
 * this is here to avoid. The global is shared by every worklet on the runtime,
 * so a cache outlives the component that first filled it.
 *
 * Keyed by `laneId:laneGeneration`. A rebuilt lane has different buffers at
 * addresses the old images do not describe, so its images must never be shown.
 */
export function laneCache<T extends Disposable>(
  laneKey: string,
  generation: number,
): FrameCache<T> {
  'worklet'
  const runtime = globalThis as unknown as {
    __pictorFrameCaches?: Record<string, FrameCache<T>>
  }
  const store = runtime.__pictorFrameCaches ?? (runtime.__pictorFrameCaches = {})
  const existing = store[laneKey]
  if (existing) return existing
  const created = createFrameCache<T>(generation)
  store[laneKey] = created
  return created
}

/**
 * Forget every cache except the lane in use, disposing what it can.
 *
 * On Skia 2.2.12 the dispose is inert — see the compatibility note in
 * `useVideoFrame` — so this bounds the *number* of stranded imports at one set
 * per lane incarnation rather than reclaiming them. Dropping the reference is
 * still right: it stops a stale image being handed to a rebuilt lane.
 */
export function dropOtherLanes<T extends Disposable>(keep: string): number {
  'worklet'
  const runtime = globalThis as unknown as {
    __pictorFrameCaches?: Record<string, FrameCache<T>>
  }
  const store = runtime.__pictorFrameCaches
  if (!store) return 0
  let dropped = 0
  for (const key in store) {
    if (key === keep) continue
    disposeAll(store[key]!)
    delete store[key]
    dropped += 1
  }
  return dropped
}
