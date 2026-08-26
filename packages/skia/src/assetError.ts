/**
 * Asset failure reporting. Free of Skia and React Native so the message
 * shaping and the `onError` forwarding are unit-testable in plain Node.
 */

/** Longest URI fragment included in an error; data URIs are megabytes. */
const MAX_URI = 96

/**
 * A URI trimmed to something safe to put in an error message.
 *
 * Inline `data:` URIs carry the whole asset, so they are reduced to their
 * media type — enough to identify the source without copying the payload into
 * a log line.
 */
export function describeUri(uri: string): string {
  if (uri.startsWith('data:')) {
    const comma = uri.indexOf(',')
    const meta = comma === -1 ? uri.slice(5) : uri.slice(5, comma)
    return `data:${meta} (${uri.length - comma - 1} chars)`
  }
  return uri.length > MAX_URI ? `${uri.slice(0, MAX_URI)}…` : uri
}

/**
 * Thrown when a layer's image source cannot be fetched or decoded.
 *
 * Surfaced through `<EditorCanvas onError>` so a failed asset shows up as a
 * reported error rather than a silently blank canvas.
 */
export class AssetLoadError extends Error {
  /** Cache identity of the asset that failed. */
  readonly assetKey: string
  /** The failing URI, truncated for logging; absent for non-URI sources. */
  readonly uri?: string
  /** The underlying fetch/decode failure. */
  readonly cause?: unknown

  constructor(assetKey: string, uri: string | null, cause: unknown) {
    const where = uri ? describeUri(uri) : assetKey
    const detail = cause instanceof Error ? cause.message : String(cause)
    super(`failed to load asset ${where}: ${detail}`)
    this.name = 'AssetLoadError'
    this.assetKey = assetKey
    if (uri) this.uri = describeUri(uri)
    this.cause = cause
  }
}

/** Minimal slice of the asset cache the forwarder needs. */
export interface AssetErrorSource {
  subscribeErrors(listener: (error: unknown) => void): () => void
}

/**
 * Bridge asset failures to a component's `onError` prop.
 *
 * The handler is read through a getter on every event rather than captured, so
 * a consumer changing `onError` never has to tear down and re-create the
 * subscription (or, worse, the renderer behind it).
 *
 * @returns an unsubscribe function for cleanup on unmount.
 */
export function forwardAssetErrors(
  assets: AssetErrorSource,
  getHandler: () => ((error: unknown) => void) | undefined,
): () => void {
  return assets.subscribeErrors((error) => {
    getHandler()?.(error)
  })
}
