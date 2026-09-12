import {
  createThumbnailPolicy,
  thumbnailKey,
  type MediaSource,
  type AbortLike,
  type Thumbnail,
  type ThumbnailProvider,
  type ThumbnailRequest,
} from '@pictor-sdk/video-core'
import { requireNative } from './player'

/**
 * `ThumbnailProvider` over Media3's retriever, with the core policy on top.
 *
 * The division is the point: `@pictor-sdk/video-core` owns deduplication, the
 * bounded cache and visible-range ordering, all of which are pure; this file
 * owns the part that needs a codec. A host that writes its own provider — for a
 * remote thumbnail service, say — reuses the policy and replaces only this.
 *
 * Results arrive as base64 JPEG rather than as a native image handle. A strip
 * thumbnail is a few kilobytes and it is drawn by React Native's own image
 * pipeline, so there is nothing here to leak and no ownership to transfer. The
 * `AHardwareBuffer` lesson applies to full-resolution frames at 30 per second,
 * not to a 64-pixel square that changes when the user scrolls.
 *
 * @experimental
 */

/** @experimental */
export interface AndroidThumbnailOptions {
  /**
   * How many decoded thumbnails to keep.
   *
   * 240 covers several screens of a dense strip at 64 px — enough that
   * scrolling back does not re-decode, bounded enough that a long project
   * cannot grow without limit.
   */
  capacity?: number
  /** How often to check whether a decode has finished, in milliseconds. */
  pollMs?: number
}

const DEFAULT_CAPACITY = 240
const DEFAULT_POLL_MS = 16

/** @experimental */
export function createAndroidThumbnailProvider(
  options: AndroidThumbnailOptions = {},
): ThumbnailProvider {
  const policy = createThumbnailPolicy<string>({
    capacity: options.capacity ?? DEFAULT_CAPACITY,
  })
  const pollMs = options.pollMs ?? DEFAULT_POLL_MS
  /** Tokens in flight, by request key, so a cancel can reach the native side. */
  const tokens = new Map<string, number>()

  function uriOf(source: MediaSource): string {
    if (typeof source === 'string') return source
    if (source && typeof source === 'object' && 'uri' in source) {
      const uri = (source as { uri?: unknown }).uri
      if (typeof uri === 'string') return uri
    }
    throw new Error(
      `@pictor-sdk/video-android: a thumbnail source is not a URI. Normalise host media to { kind: 'uri', uri } first. Received: ${JSON.stringify(source)}`,
    )
  }

  return {
    async request(request: ThumbnailRequest, signal?: AbortLike): Promise<Thumbnail | null> {
      const key = thumbnailKey(request)
      const cached = policy.get(request)
      if (cached !== undefined) {
        return { image: cached, sourceTimeUs: request.sourceTimeUs, size: { width: 0, height: 0 } }
      }
      if (signal?.aborted) return null

      const native = requireNative()
      policy.begin(request)
      const token = native.thumbnailRequest(
        uriOf(request.source),
        request.sourceTimeUs,
        request.widthPx,
      )
      tokens.set(key, token)

      const stop = () => {
        native.thumbnailCancel(token)
        tokens.delete(key)
        policy.cancel(request)
      }
      signal?.addEventListener('abort', stop, { once: true })

      try {
        // Poll rather than await a bridged Promise: the native side is a token
        // API precisely so a request can be abandoned, and a Promise that
        // cannot be cancelled would decode frames nobody will see.
        for (;;) {
          if (signal?.aborted) return null
          const data = native.thumbnailTake(token)
          if (data !== null && data !== undefined) {
            tokens.delete(key)
            const evicted = policy.store(request, `data:image/jpeg;base64,${data}`)
            // Base64 strings are garbage-collected; eviction is bookkeeping
            // rather than disposal, and the returned values are ignored on
            // purpose. A provider handing back native images would dispose here.
            void evicted
            return {
              image: policy.get(request)!,
              sourceTimeUs: request.sourceTimeUs,
              size: { width: request.widthPx, height: 0 },
            }
          }
          const error = native.thumbnailError(token)
          if (error !== null && error !== undefined) {
            tokens.delete(key)
            policy.cancel(request)
            return null
          }
          if (!native.thumbnailRunning(token)) {
            // Neither a result nor an error, and not running: the frame could
            // not be produced. A source can legitimately have no frame at a
            // time — past the end of a variable-rate clip, for instance.
            tokens.delete(key)
            policy.cancel(request)
            return null
          }
          await new Promise<void>((resolve) => setTimeout(() => resolve(), pollMs))
        }
      } finally {
        signal?.removeEventListener('abort', stop)
      }
    },

    releaseSource(source: MediaSource) {
      policy.evictSource(source)
      requireNative().thumbnailReleaseSource(uriOf(source))
    },

    release() {
      for (const token of tokens.values()) requireNative().thumbnailCancel(token)
      tokens.clear()
      policy.clear()
      requireNative().thumbnailReleaseAll()
    },
  }
}

/** Decode counters, for gates and diagnostics. @experimental */
export function thumbnailCounters(): {
  decoded: number
  cancelled: number
  failed: number
  running: number
  retrievers: number
} {
  return requireNative().thumbnailCounters() as {
    decoded: number
    cancelled: number
    failed: number
    running: number
    retrievers: number
  }
}
