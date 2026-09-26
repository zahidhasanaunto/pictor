import {
  createThumbnailPolicy,
  thumbnailKey,
  type AbortLike,
  type MediaSource,
  type Thumbnail,
  type ThumbnailProvider,
  type ThumbnailRequest,
} from '@pictor-sdk/video-core'
import { nativeVideoIos } from './native'

/**
 * `ThumbnailProvider` over `AVAssetImageGenerator`, with the core policy on top.
 *
 * The division is the same one the Android provider makes, and for the same
 * reason: `@pictor-sdk/video-core` owns deduplication, the bounded cache and
 * visible-range ordering — all pure, all tested without a device — and this
 * file owns only the part that needs a decoder. A host writing its own provider
 * reuses the policy and replaces this.
 *
 * Results arrive as base64 JPEG rather than as a native image handle, which is
 * also what Android returns: the timeline then has one kind of thumbnail rather
 * than two. A strip thumbnail is a few kilobytes drawn by React Native's own
 * image pipeline, so there is nothing to leak and no ownership to transfer.
 *
 * @experimental
 */
export interface IosThumbnailOptions {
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
  /**
   * How long to wait for one frame before giving up.
   *
   * A generator that never calls back would otherwise be polled forever. Three
   * seconds is far longer than any frame this is asked for takes and short
   * enough that a stuck source does not hold a strip slot for the session.
   */
  timeoutMs?: number
}

const DEFAULT_CAPACITY = 240
const DEFAULT_POLL_MS = 16
const DEFAULT_TIMEOUT_MS = 3_000

function uriOf(source: MediaSource): string {
  if (typeof source === 'string') return source
  if (source && typeof source === 'object' && 'uri' in source) {
    const uri = (source as { uri?: unknown }).uri
    if (typeof uri === 'string') return uri
  }
  throw new Error(
    `@pictor-sdk/video-ios: a thumbnail source is not a URI. Normalise host media to ` +
      `{ kind: 'uri', uri } first. Received: ${JSON.stringify(source)}`,
  )
}

/** @experimental */
export function createIosThumbnailProvider(
  options: IosThumbnailOptions = {},
): ThumbnailProvider {
  const policy = createThumbnailPolicy<string>({
    capacity: options.capacity ?? DEFAULT_CAPACITY,
  })
  const pollMs = options.pollMs ?? DEFAULT_POLL_MS
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  /** Tokens in flight, by request key, so a cancel can reach the native side. */
  const tokens = new Map<string, number>()

  return {
    async request(
      request: ThumbnailRequest,
      signal?: AbortLike,
    ): Promise<Thumbnail | null> {
      const key = thumbnailKey(request)
      const cached = policy.get(request)
      if (cached !== undefined) {
        return { image: cached, sourceTimeUs: request.sourceTimeUs, size: { width: 0, height: 0 } }
      }
      if (signal?.aborted) return null

      const native = nativeVideoIos()
      if (!native) return null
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

      const deadline = Date.now() + timeoutMs
      try {
        /*
          Polled rather than awaited. The native side is a token API precisely so
          a request can be abandoned: a strip that scrolls fast gives up on far
          more frames than it shows, and a promise that cannot be cancelled would
          decode a screenful nobody will see.
        */
        for (;;) {
          if (signal?.aborted) return null
          const data = native.thumbnailTake(token)
          if (data === '') {
            // The generator answered "there will be no picture". A source can
            // legitimately have no frame at a time.
            tokens.delete(key)
            policy.cancel(request)
            return null
          }
          if (data != null) {
            tokens.delete(key)
            policy.store(request, `data:image/jpeg;base64,${data}`)
            return {
              image: policy.get(request)!,
              sourceTimeUs: request.sourceTimeUs,
              size: { width: request.widthPx, height: 0 },
            }
          }
          if (Date.now() > deadline) {
            stop()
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
      nativeVideoIos()?.thumbnailRelease(uriOf(source))
    },

    release() {
      const native = nativeVideoIos()
      for (const token of tokens.values()) native?.thumbnailCancel(token)
      tokens.clear()
      policy.clear()
    },
  }
}
