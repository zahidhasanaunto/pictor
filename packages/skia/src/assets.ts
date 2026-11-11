import { Image as RNImage } from 'react-native'
import { Skia, type SkImage } from '@shopify/react-native-skia'
import { AssetLoadError, describeUri } from './assetError'
import { createAssetStore } from './assetStore'
import type { DecodedAnimatedImage, SkiaAnimatedDecoder } from './animatedImage'
import { isDataUri, parseDataUri } from './math/dataUri'

/**
 * Async cache from opaque layer `source` values to decoded SkImages, keyed by
 * source identity. Layers render null until resolved; the canvas subscribes
 * and redraws on resolve. Decoded full-res sources are kept once (memory
 * budget: ARCHITECTURE.md).
 */
export interface AssetCache {
  /** Synchronous lookup — null while loading, or after a failed load. */
  resolve(source: unknown): SkImage | null
  /**
   * Synchronous lookup of a decoded animation, when an animated decoder is
   * configured. Null while loading, after failure, or for a static-only cache.
   */
  resolveAnimation?(source: unknown): DecodedAnimatedImage | null
  /** Kick off (or join) animated decoding; rejects if it cannot decode. */
  ensureAnimation?(source: unknown): Promise<DecodedAnimatedImage>
  /** Kick off (or join) loading; rejects if the source cannot be decoded. */
  ensure(source: unknown): Promise<SkImage>
  /** Notified whenever any pending asset finishes loading. */
  subscribe(listener: () => void): () => void
  /**
   * Notified when an asset fails to load, with an {@link AssetLoadError}.
   *
   * A failed source is remembered, so a broken URI is neither retried nor
   * re-reported on every render. Each failure is announced once per cache
   * lifetime — a failure that happened before anyone subscribed reaches the
   * first subscriber, and remounting does not replay it.
   * `<EditorCanvas onError>` forwards these.
   */
  subscribeErrors(listener: (error: unknown) => void): () => void
  /**
   * Forget a cached image or a recorded failure so the next use loads again.
   * A load still in flight is superseded rather than allowed to write back,
   * and a retry that fails is reported as a fresh error.
   */
  invalidate(source: unknown): void
  /** Stable string identity for a source (also used as thumbnail cache key). */
  keyFor(source: unknown): string
}

function isSkImage(source: unknown): source is SkImage {
  return (
    typeof source === 'object' &&
    source !== null &&
    typeof (source as SkImage).encodeToBytes === 'function'
  )
}

/**
 * Reduce any image source to a URI Skia can load.
 *
 * Accepts what React Native accepts — a string, a `{ uri }`, or a Metro asset
 * id from `require()` — which is why `ImageLayerData.source` is `unknown` in
 * core: the shape is the platform's business, not the document model's.
 */
export function sourceToUri(source: unknown): string | null {
  if (typeof source === 'string') return source
  if (typeof source === 'number') {
    // Metro asset id — resolve through RN's asset registry.
    const resolved = RNImage.resolveAssetSource(source as never)
    return resolved?.uri ?? null
  }
  if (typeof source === 'object' && source !== null && 'uri' in source) {
    const uri = (source as { uri?: unknown }).uri
    return typeof uri === 'string' ? uri : null
  }
  return null
}

/** Options for {@link createAssetCache}. @experimental */
export interface AssetCacheOptions {
  /** Decoder for animated sources. Without it, animated layers stay not-ready. */
  animatedDecoder?: SkiaAnimatedDecoder
}

/**
 * A decoded-image cache keyed by source.
 *
 * Keyed structurally for strings and asset ids, and by identity for objects, so
 * an inline `{ uri }` recreated each render does not decode the image again.
 * When an animated decoder is configured, the same cache also holds decoded
 * animations, and a failure to decode one is reported through the same error
 * subscription as a still.
 */
export function createAssetCache(options: AssetCacheOptions = {}): AssetCache {
  const objectKeys = new WeakMap<object, string>()
  let nextObjectKey = 0

  function keyFor(source: unknown): string {
    if (typeof source === 'string') return `uri:${source}`
    if (typeof source === 'number') return `asset:${source}`
    if (typeof source === 'object' && source !== null) {
      const uri = sourceToUri(source)
      if (uri) return `uri:${uri}`
      let key = objectKeys.get(source)
      if (!key) {
        key = `obj:${nextObjectKey++}`
        objectKeys.set(source, key)
      }
      return key
    }
    return `value:${String(source)}`
  }

  async function load(source: unknown): Promise<SkImage> {
    const uri = sourceToUri(source)
    if (!uri) throw new Error(`unresolvable asset source: ${String(source)}`)
    // Skia.Data.fromURI fetches, so it cannot read an inlined asset; decode
    // base64 data URIs directly instead.
    const inline = parseDataUri(uri)
    if (!inline && isDataUri(uri)) {
      throw new Error('unsupported data URI: only base64 payloads are supported')
    }
    const data = inline ? Skia.Data.fromBase64(inline.base64) : await Skia.Data.fromURI(uri)
    const image = Skia.Image.MakeImageFromEncoded(data)
    if (!image) throw new Error(`failed to decode image: ${describeUri(uri)}`)
    return image
  }

  const stills = createAssetStore<SkImage>({
    keyFor,
    load,
    // an SkImage passed straight through is already decoded
    passthrough: (source) => (isSkImage(source) ? source : null),
    wrapError: (error, source, key) => new AssetLoadError(key, sourceToUri(source), error),
  })

  if (!options.animatedDecoder) return stills

  async function loadAnimation(source: unknown): Promise<DecodedAnimatedImage> {
    const uri = sourceToUri(source)
    if (!uri) throw new Error(`unresolvable animated source: ${String(source)}`)
    const inline = parseDataUri(uri)
    if (!inline && isDataUri(uri)) {
      throw new Error('unsupported data URI: only base64 payloads are supported')
    }
    const data = inline ? Skia.Data.fromBase64(inline.base64) : await Skia.Data.fromURI(uri)
    const result = options.animatedDecoder!.decode(data)
    if (result.status === 'invalid') throw new Error(result.reason)
    if (result.status === 'cancelled') throw new Error('animated decode was cancelled')
    return result.decoded
  }

  const animations = createAssetStore<DecodedAnimatedImage>({
    keyFor: (source) => `animated:${keyFor(source)}`,
    load: (source) => loadAnimation(source),
    // A host may already hold decoded frames and hand them straight through.
    passthrough: (source) =>
      typeof source === 'object' &&
      source !== null &&
      Array.isArray((source as { frames?: unknown }).frames) &&
      (source as { schedule?: unknown }).schedule !== undefined
        ? (source as DecodedAnimatedImage)
        : null,
    wrapError: (error, source, key) => new AssetLoadError(key, sourceToUri(source), error),
  })

  return {
    ...stills,
    resolveAnimation: (source) => animations.resolve(source),
    ensureAnimation: (source) => animations.ensure(source),
    subscribe(listener) {
      const stopStill = stills.subscribe(listener)
      const stopAnimated = animations.subscribe(listener)
      return () => {
        stopStill()
        stopAnimated()
      }
    },
    subscribeErrors(listener) {
      const stopStill = stills.subscribeErrors(listener)
      const stopAnimated = animations.subscribeErrors(listener)
      return () => {
        stopStill()
        stopAnimated()
      }
    },
    invalidate(source) {
      stills.invalidate(source)
      animations.invalidate(source)
    },
  }
}
