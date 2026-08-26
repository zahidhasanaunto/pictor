import { Image as RNImage } from 'react-native'
import { Skia, type SkImage } from '@shopify/react-native-skia'
import { isDataUri, parseDataUri } from './math/dataUri'

/**
 * Async cache from opaque layer `source` values to decoded SkImages, keyed by
 * source identity. Layers render null until resolved; the canvas subscribes
 * and redraws on resolve. Decoded full-res sources are kept once (memory
 * budget: ARCHITECTURE.md).
 */
export interface AssetCache {
  /** Synchronous lookup — null while loading (or on failure). */
  resolve(source: unknown): SkImage | null
  /** Kick off (or join) loading; resolves with the decoded image. */
  ensure(source: unknown): Promise<SkImage>
  /** Notified whenever any pending asset finishes loading. */
  subscribe(listener: () => void): () => void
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

export function createAssetCache(): AssetCache {
  const images = new Map<string, SkImage>()
  const pending = new Map<string, Promise<SkImage>>()
  const listeners = new Set<() => void>()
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

  function emit() {
    for (const l of [...listeners]) l()
  }

  async function load(source: unknown): Promise<SkImage> {
    if (isSkImage(source)) return source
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
    if (!image) throw new Error(`failed to decode image: ${uri.slice(0, 64)}`)
    return image
  }

  return {
    keyFor,
    resolve(source) {
      if (isSkImage(source)) return source
      const key = keyFor(source)
      const hit = images.get(key)
      if (hit) return hit
      if (!pending.has(key)) {
        const promise = load(source)
          .then((image) => {
            images.set(key, image)
            pending.delete(key)
            emit()
            return image
          })
          .catch((err) => {
            pending.delete(key)
            throw err
          })
        pending.set(key, promise)
        // avoid unhandled rejection warnings for fire-and-forget resolves
        promise.catch(() => {})
      }
      return null
    },
    ensure(source) {
      if (isSkImage(source)) return Promise.resolve(source)
      const key = keyFor(source)
      const hit = images.get(key)
      if (hit) return Promise.resolve(hit)
      const inFlight = pending.get(key)
      if (inFlight) return inFlight
      const promise = load(source)
        .then((image) => {
          images.set(key, image)
          pending.delete(key)
          emit()
          return image
        })
        .catch((err) => {
          pending.delete(key)
          throw err
        })
      pending.set(key, promise)
      return promise
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}
