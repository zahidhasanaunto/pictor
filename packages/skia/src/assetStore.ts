/**
 * The async load-state machine behind the asset cache.
 *
 * Deliberately free of Skia and React Native: the loader is injected, so the
 * dedupe / notify / failure semantics are unit-testable in plain Node while
 * `assets.ts` supplies the real Skia decoder.
 */

export interface AssetStoreOptions<T> {
  /** Stable string identity for a source. */
  keyFor(source: unknown): string
  /** Decode a source. Rejecting marks the key failed. */
  load(source: unknown, key: string): Promise<T>
  /** Sources that are already decoded values and bypass the cache entirely. */
  passthrough?(source: unknown): T | null
  /** Add context to a rejection before it reaches error subscribers. */
  wrapError?(error: unknown, source: unknown, key: string): unknown
}

export interface AssetStore<T> {
  /** Synchronous lookup — null while loading, or after a failure. */
  resolve(source: unknown): T | null
  /** Kick off (or join) loading; rejects if the source cannot be decoded. */
  ensure(source: unknown): Promise<T>
  /** Notified whenever a pending asset finishes loading successfully. */
  subscribe(listener: () => void): () => void
  /** Notified once per asset that fails to load. */
  subscribeErrors(listener: (error: unknown) => void): () => void
  /** Forget a cached image or a recorded failure so the next use retries. */
  invalidate(source: unknown): void
  keyFor(source: unknown): string
}

export function createAssetStore<T>(options: AssetStoreOptions<T>): AssetStore<T> {
  const values = new Map<string, T>()
  const pending = new Map<string, Promise<T>>()
  /**
   * Keys whose load rejected. This is what stops a broken URI from being
   * retried — and re-reported — on every single render, which is otherwise
   * what happens when a synchronous `resolve` is the thing that starts loads.
   */
  const failures = new Map<string, unknown>()
  const listeners = new Set<() => void>()
  const errorListeners = new Set<(error: unknown) => void>()

  function emitChange() {
    for (const listener of [...listeners]) listener()
  }

  function emitError(error: unknown) {
    for (const listener of [...errorListeners]) {
      // a throwing subscriber must not turn into an unhandled rejection
      try {
        listener(error)
      } catch {
        /* ignore */
      }
    }
  }

  function start(source: unknown, key: string): Promise<T> {
    const promise = options.load(source, key).then(
      (value) => {
        values.set(key, value)
        pending.delete(key)
        emitChange()
        return value
      },
      (error: unknown) => {
        pending.delete(key)
        const wrapped = options.wrapError ? options.wrapError(error, source, key) : error
        // exactly one report per failed asset, until it is invalidated
        if (!failures.has(key)) {
          failures.set(key, wrapped)
          emitError(wrapped)
        }
        throw wrapped
      },
    )
    pending.set(key, promise)
    return promise
  }

  return {
    keyFor: options.keyFor,

    resolve(source) {
      const direct = options.passthrough?.(source)
      if (direct != null) return direct
      const key = options.keyFor(source)
      const hit = values.get(key)
      if (hit != null) return hit
      if (failures.has(key)) return null
      if (!pending.has(key)) {
        // fire-and-forget: the rejection is reported through subscribeErrors,
        // so swallow it here rather than leaving it unhandled
        start(source, key).catch(() => {})
      }
      return null
    },

    ensure(source) {
      const direct = options.passthrough?.(source)
      if (direct != null) return Promise.resolve(direct)
      const key = options.keyFor(source)
      const hit = values.get(key)
      if (hit != null) return Promise.resolve(hit)
      // a known-bad source rejects without re-attempting the decode
      if (failures.has(key)) return Promise.reject(failures.get(key))
      const inFlight = pending.get(key)
      if (inFlight) return inFlight
      return start(source, key)
    },

    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },

    subscribeErrors(listener) {
      errorListeners.add(listener)
      // Loads are started by a synchronous `resolve` during render, so an
      // asset can already have failed by the time a component's effect
      // subscribes. Replay what is already known to the new listener — it
      // still sees each failure exactly once.
      for (const error of [...failures.values()]) {
        try {
          listener(error)
        } catch {
          /* ignore */
        }
      }
      return () => errorListeners.delete(listener)
    },

    invalidate(source) {
      const key = options.keyFor(source)
      values.delete(key)
      failures.delete(key)
    },
  }
}
