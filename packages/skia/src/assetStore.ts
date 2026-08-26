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
  /**
   * Notified when an asset fails to load.
   *
   * Each failure is announced **once per cache lifetime**. A failure that
   * happened before anyone was listening is handed to the first subscriber
   * that arrives; after that it is not replayed, so remounting a canvas (or
   * React re-running the effect in Strict Mode) cannot report it twice.
   * `invalidate` resets this for a genuine retry.
   */
  subscribeErrors(listener: (error: unknown) => void): () => void
  /**
   * Forget a cached value or a recorded failure so the next use loads again.
   * Any load still in flight for that source is superseded: its result is
   * discarded rather than written back, and a retry starts fresh work.
   */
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
  /**
   * Failures already announced. Announcement is once per cache lifetime, not
   * once per subscription: a canvas that unmounts and remounts — or an effect
   * that React re-runs in Strict Mode — must not replay the same failure.
   * `invalidate` clears the mark so a genuine retry can report again.
   */
  const announced = new Set<string>()
  /**
   * Bumped by `invalidate` so a load already in flight cannot write its result
   * back over the invalidation, and a retry never joins the superseded work.
   */
  const generations = new Map<string, number>()
  const listeners = new Set<() => void>()
  const errorListeners = new Set<(error: unknown) => void>()

  function emitChange() {
    for (const listener of [...listeners]) listener()
  }

  function deliver(listener: (error: unknown) => void, error: unknown) {
    // a throwing subscriber must not turn into an unhandled rejection
    try {
      listener(error)
    } catch {
      /* ignore */
    }
  }

  /**
   * Announce a failure once, to whoever is listening now. With nobody
   * listening it stays unannounced so the first subscriber to arrive still
   * gets it — announcing to an empty room would lose the report entirely.
   */
  function announce(key: string, error: unknown) {
    if (announced.has(key) || errorListeners.size === 0) return
    announced.add(key)
    for (const listener of [...errorListeners]) deliver(listener, error)
  }

  function start(source: unknown, key: string): Promise<T> {
    const generation = generations.get(key) ?? 0
    const superseded = () => (generations.get(key) ?? 0) !== generation
    const promise: Promise<T> = options.load(source, key).then(
      (value) => {
        // only clear the slot if a retry has not already taken it
        if (pending.get(key) === promise) pending.delete(key)
        if (superseded()) return value
        values.set(key, value)
        emitChange()
        return value
      },
      (error: unknown) => {
        if (pending.get(key) === promise) pending.delete(key)
        const wrapped = options.wrapError ? options.wrapError(error, source, key) : error
        // an invalidated load still rejects its own callers, but must not
        // latch or report — the retry owns that outcome now
        if (superseded()) throw wrapped
        failures.set(key, wrapped)
        announce(key, wrapped)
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
      // asset can already have failed before anything was listening. Hand
      // those over now — but only the ones never announced, so a remount does
      // not replay failures the previous subscriber already saw.
      for (const [key, error] of [...failures]) {
        if (announced.has(key)) continue
        announced.add(key)
        deliver(listener, error)
      }
      return () => errorListeners.delete(listener)
    },

    invalidate(source) {
      const key = options.keyFor(source)
      // supersede any in-flight load for this key before dropping state, so a
      // slow request cannot repopulate what we are about to clear
      generations.set(key, (generations.get(key) ?? 0) + 1)
      values.delete(key)
      failures.delete(key)
      announced.delete(key)
      pending.delete(key)
    },
  }
}
