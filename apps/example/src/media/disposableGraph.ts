/**
 * Ownership of a disposable resource across a component's life.
 *
 * ## Why neither `useMemo` nor a ref is enough
 *
 * `useMemo` is a performance hint React may discard, so a resource held there
 * can be replaced while the subscription it owned outlives it. A ref survives
 * that, but not Strict Effects: React replays `setup → cleanup → setup` with no
 * render in between, so a value read during render was captured *before* the
 * cleanup and every prop and callback from that render points at a disposed
 * object — with no later render to correct them.
 *
 * There is one pattern here, deliberately. A second, weaker one kept around
 * because it had tests would be an invitation to reach for it.
 *
 * It is not a hook: the lifecycle it has to survive is the thing being tested,
 * and a plain object can be driven through that lifecycle without a renderer.
 */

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
