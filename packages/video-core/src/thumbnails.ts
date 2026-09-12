import { type Micros } from './time'
import { type MediaSource, type Size } from './types'

/**
 * The thumbnail contract, and the pure policy every implementation needs.
 *
 * A timeline strip asks for hundreds of frames and throws most of them away as
 * the user scrolls. Three things make that affordable, and none of them is
 * decoding: not asking twice for the same frame, not keeping every frame
 * forever, and asking for what is on screen before what is not. All three are
 * arithmetic and bookkeeping, so they live here — pure, tested, and shared by
 * every adapter — while the decoding lives in the adapter that has a codec.
 *
 * **This package never decodes.** {@link ThumbnailProvider} is implemented by
 * `@pictor-sdk/video-android` and injected; core states the shape and the policy.
 *
 * @experimental
 */

/**
 * The part of `AbortSignal` this contract uses.
 *
 * Structural rather than the DOM type: `@pictor-sdk/video-core` must build and test
 * in plain Node with no DOM lib, and a real `AbortSignal` satisfies this
 * shape. Callers pass the standard one; the contract does not require it to
 * exist.
 *
 * @experimental
 */
export interface AbortLike {
  readonly aborted: boolean
  addEventListener(type: 'abort', listener: () => void, options?: { once?: boolean }): void
  removeEventListener(type: 'abort', listener: () => void): void
}

/** One frame of one source, at one width. @experimental */
export interface ThumbnailRequest {
  source: MediaSource
  /** Where to read, in **source** time — not timeline time. */
  sourceTimeUs: Micros
  /** Requested width in device pixels. Height follows the source aspect. */
  widthPx: number
}

/** What an adapter hands back. The image type is the renderer's. @experimental */
export interface Thumbnail {
  /** Opaque to this package: an `SkImage`, a URI, whatever the adapter makes. */
  image: unknown
  /** The source time actually decoded, which may differ from the request. */
  sourceTimeUs: Micros
  size: Size
}

/**
 * Decodes still frames for a timeline strip.
 *
 * Implemented by an adapter, injected by the host. Every method is asynchronous
 * because every real implementation is.
 *
 * @experimental
 */
export interface ThumbnailProvider {
  /**
   * The frame at a source time, or null if it cannot be produced.
   *
   * Must be cancellable: a strip that scrolls fast abandons far more requests
   * than it uses, and a provider that cannot be told to stop will decode a
   * screenful of frames nobody will see. A cancelled request rejects with an
   * `AbortError` or resolves to null, and either is acceptable as long as it
   * stops the work.
   */
  request(request: ThumbnailRequest, signal?: AbortLike): Promise<Thumbnail | null>
  /** Release everything held for a source. Called when a clip's source changes. */
  releaseSource(source: MediaSource): void
  /** Release everything. Called when the editor unmounts. */
  release(): void
}

/**
 * A stable identity for a request.
 *
 * The source is serialised rather than compared by reference, because a host
 * that rebuilds its descriptors on every render would otherwise defeat the
 * cache entirely — every frame a miss, every scroll a decode storm.
 */
export function thumbnailKey(request: ThumbnailRequest): string {
  return `${JSON.stringify(request.source)}@${request.sourceTimeUs}#${request.widthPx}`
}

/** @experimental */
export interface ThumbnailWindow {
  /** Source time of the clip's first thumbnail — its trim, not zero. */
  startUs: Micros
  endUs: Micros
  /** Spacing between frames. Derived from the strip's pixels-per-second. */
  everyUs: Micros
}

/**
 * The source times a clip's strip needs.
 *
 * Always at least one for a non-empty window: a clip shorter than the spacing
 * still has to show something, and an empty strip reads as a broken clip rather
 * than a short one.
 */
export function thumbnailTimes(window: ThumbnailWindow): Micros[] {
  if (!(window.everyUs > 0)) {
    throw new Error(`thumbnailTimes: everyUs must be positive, received ${window.everyUs}`)
  }
  if (window.endUs <= window.startUs) return []
  const times: Micros[] = []
  for (let t = window.startUs; t < window.endUs; t += window.everyUs) times.push(t)
  return times.length > 0 ? times : [window.startUs]
}

/** A visible span of source time. @experimental */
export interface VisibleRange {
  fromUs: Micros
  toUs: Micros
}

/**
 * Reorder requests so what is on screen is decoded first.
 *
 * Nothing is dropped — a frame just outside the viewport is usually about to
 * enter it, and discarding it means decoding it again a moment later. Off-screen
 * frames are ordered by distance from the viewport, so the strip fills outwards
 * from what the user is actually looking at.
 */
export function prioritise(times: readonly Micros[], visible: VisibleRange): Micros[] {
  const distance = (t: Micros) =>
    t < visible.fromUs ? visible.fromUs - t : t > visible.toUs ? t - visible.toUs : 0
  return [...times].sort((a, b) => {
    const da = distance(a)
    const db = distance(b)
    return da === db ? a - b : da - db
  })
}

/** Whether a request is already answered, already running, or neither. */
export type ThumbnailLookup = 'hit' | 'pending' | 'miss'

/** @experimental */
export interface ThumbnailPolicy<T = unknown> {
  lookup(request: ThumbnailRequest): ThumbnailLookup
  get(request: ThumbnailRequest): T | undefined
  /** Mark a request as in flight, so a duplicate is not issued. */
  begin(request: ThumbnailRequest): void
  /** Store a result. Returns whatever was evicted, for the caller to dispose. */
  store(request: ThumbnailRequest, value: T): T[]
  /** Abandon an in-flight request. */
  cancel(request: ThumbnailRequest): void
  /** Drop everything for one source. Returns the values, for disposal. */
  evictSource(source: MediaSource): T[]
  /** Drop everything. Returns the values, for disposal. */
  clear(): T[]
  size(): number
  pending(): number
}

/** @experimental */
export interface ThumbnailPolicyOptions {
  /** How many decoded frames to keep. Bounded on purpose. */
  capacity: number
}

/**
 * Least-recently-used cache plus in-flight bookkeeping.
 *
 * Eviction **returns** what it removed rather than disposing it, because this
 * package cannot dispose an `SkImage` and must not pretend to. The caller owns
 * the images and is told exactly which ones it no longer needs — the same
 * ownership rule the presentation path uses, for the same reason: a cache that
 * frees what someone else may still be drawing is a crash, and one that frees
 * nothing is a leak.
 */
export function createThumbnailPolicy<T = unknown>(
  options: ThumbnailPolicyOptions,
): ThumbnailPolicy<T> {
  const capacity = Math.max(1, Math.floor(options.capacity))
  // A Map iterates in insertion order, so re-inserting on read makes the first
  // entry the least recently used. No separate list to keep consistent.
  const entries = new Map<string, T>()
  const inFlight = new Set<string>()

  function touch(key: string): T | undefined {
    if (!entries.has(key)) return undefined
    const value = entries.get(key)!
    entries.delete(key)
    entries.set(key, value)
    return value
  }

  return {
    lookup(request) {
      const key = thumbnailKey(request)
      if (entries.has(key)) return 'hit'
      return inFlight.has(key) ? 'pending' : 'miss'
    },

    get(request) {
      return touch(thumbnailKey(request))
    },

    begin(request) {
      inFlight.add(thumbnailKey(request))
    },

    store(request, value) {
      const key = thumbnailKey(request)
      inFlight.delete(key)
      const evicted: T[] = []
      if (entries.has(key)) {
        // Replacing an entry is not a reason to evict anything else, but the
        // old value still belongs to the caller.
        evicted.push(entries.get(key)!)
        entries.delete(key)
      }
      entries.set(key, value)
      while (entries.size > capacity) {
        const oldest = entries.keys().next()
        if (oldest.done) break
        evicted.push(entries.get(oldest.value)!)
        entries.delete(oldest.value)
      }
      return evicted
    },

    cancel(request) {
      inFlight.delete(thumbnailKey(request))
    },

    evictSource(source) {
      const prefix = `${JSON.stringify(source)}@`
      const dropped: T[] = []
      for (const [key, value] of [...entries]) {
        if (!key.startsWith(prefix)) continue
        dropped.push(value)
        entries.delete(key)
      }
      for (const key of [...inFlight]) {
        if (key.startsWith(prefix)) inFlight.delete(key)
      }
      return dropped
    },

    clear() {
      const all = [...entries.values()]
      entries.clear()
      inFlight.clear()
      return all
    },

    size: () => entries.size,
    pending: () => inFlight.size,
  }
}
