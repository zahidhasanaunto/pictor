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

/**
 * Ownership that survives Strict Effects, where a holder does not.
 *
 * ## The sequence a holder cannot survive
 *
 * React may replay `setup → cleanup → setup` **without a render in between**.
 * A component that acquires during render and releases in a cleanup therefore
 * holds a reference taken before the cleanup: after the replay, every consumer
 * built from that render — props, callbacks, closures — is pointing at a
 * disposed object. No later `get()` saves them, because no later render
 * happened.
 *
 * So creation moves into the effect and the instance is *published* rather than
 * read. Consumers see `null` until a live one exists, which is a state the UI
 * has to show honestly — an initialising instant — rather than a dead object it
 * cannot tell apart from a working one.
 */
export interface ResourceOwner {
  /** Run on effect setup. Returns the cleanup. */
  setup(): () => void
  readonly created: number
  readonly disposed: number
}

export function createResourceOwner<T extends { dispose(): void }>(
  factory: () => T,
  publish: (instance: T | null) => void,
): ResourceOwner {
  let created = 0
  let disposed = 0

  return {
    setup() {
      const instance = factory()
      created += 1
      publish(instance)
      let released = false
      return () => {
        if (released) return
        released = true
        // Unpublished before disposal: a consumer that reads between the two
        // must see "nothing yet", never a disposed instance.
        publish(null)
        disposed += 1
        instance.dispose()
      }
    },
    get created() {
      return created
    },
    get disposed() {
      return disposed
    },
  }
}
