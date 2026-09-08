/**
 * Ownership of a disposable resource across a component's life.
 *
 * ## Why `useMemo` is not enough
 *
 * `useMemo` is a performance hint. React is explicitly allowed to throw a
 * memoised value away and recompute it, so a resource held there can be
 * silently replaced — and if the old one owned a subscription, that
 * subscription outlives the value that made it.
 *
 * Worse in development: StrictMode mounts, unmounts and remounts. A
 * `useEffect` cleanup that disposes the memoised value therefore **disposes the
 * graph the second mount is about to use**, and every later call goes to a dead
 * object. Nothing about that is visible until a font never loads.
 *
 * ## What this does instead
 *
 * The instance lives in a ref and is created on demand. Disposal clears the
 * ref, so the next access builds a fresh one rather than handing back a corpse.
 * There is one live instance at a time, each disposed exactly once, and a
 * mount/unmount/remount ends with nothing live.
 *
 * It is deliberately not a hook: the lifecycle it has to survive is the thing
 * being tested, and a plain object can be driven through that lifecycle without
 * a renderer.
 */

export interface DisposableHolder<T> {
  /** The live instance, created if there is not one. */
  get(): T
  /** Dispose the current instance, if any. Safe to call more than once. */
  release(): void
  /** How many instances have been created. For tests and diagnostics. */
  readonly created: number
  /** How many have been disposed. */
  readonly disposed: number
  /** Whether one is live right now. */
  readonly live: boolean
}

export function createDisposableHolder<T extends { dispose(): void }>(
  factory: () => T,
): DisposableHolder<T> {
  let current: T | null = null
  let created = 0
  let disposed = 0

  return {
    get() {
      if (current === null) {
        current = factory()
        created += 1
      }
      return current
    },
    release() {
      // Cleared before disposing, so a `dispose` that throws still leaves the
      // holder able to build a fresh instance rather than stuck on a dead one.
      const instance = current
      current = null
      if (instance === null) return
      disposed += 1
      instance.dispose()
    },
    get created() {
      return created
    },
    get disposed() {
      return disposed
    },
    get live() {
      return current !== null
    },
  }
}
