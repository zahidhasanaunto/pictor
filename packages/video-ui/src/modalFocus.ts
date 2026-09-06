/**
 * Getting accessibility focus into a modal exactly once, at the right moment.
 *
 * ## Why this is not a timeout
 *
 * A focus request lands nowhere if the view is not laid out yet, and a modal is
 * not laid out when it is asked to appear — so the tempting fix is
 * `setTimeout(focus, 300)`. That is a guess about a device, and it is wrong on
 * both ends: too short on a cold start with a hundred rows, and needlessly slow
 * everywhere else. Worse, it fails *silently* — focus simply stays where it was,
 * which reads as "the modal did not open" to someone who cannot see it.
 *
 * So the two facts are coordinated instead. The window says when it is showing;
 * the target row says when it has been laid out. Focus goes when both are true,
 * whichever order they arrive in, and once.
 *
 * ## What it refuses to do
 *
 * Fire after a close, after a disposal, or twice. Each of those is reachable by
 * ordinary use — closing a modal while it is still opening, a selection
 * disappearing under a pending request, a screen unmounting mid-animation — and
 * each produces a focus jump to somewhere the person did not go.
 *
 * @experimental
 */

/** What a pending request is waiting for. @experimental */
export interface FocusRequest {
  /** Opaque to this module; the caller maps it to a node. */
  key: string
}

/** @experimental */
export interface ModalFocusCoordinator {
  /** The modal was asked to appear, targeting `key`. */
  open(key: string): void
  /** The window is on screen. */
  shown(): void
  /** Something was laid out. Only the awaited key matters. */
  laidOut(key: string): void
  /**
   * Retarget a pending request.
   *
   * For a selection that disappears while the modal is opening: the row that
   * was going to be focused no longer exists, and focusing nothing leaves a
   * person in a window with no cursor.
   */
  retarget(key: string): void
  /** Closing. Cancels anything pending. */
  close(): void
  /** Unmounting. Cancels anything pending, permanently. */
  dispose(): void
  /** For assertions: what is still awaited, if anything. */
  readonly pending: FocusRequest | null
}

/** @experimental */
export function createModalFocusCoordinator(options: {
  focus: (key: string) => void
}): ModalFocusCoordinator {
  let target: string | null = null
  let isShown = false
  let laid = new Set<string>()
  let delivered = false
  let disposed = false

  const tryDeliver = () => {
    if (disposed || delivered || target === null) return
    // Both facts, in either order. A modal can lay its content out before the
    // window reports showing, and does on a warm start.
    if (!isShown || !laid.has(target)) return
    delivered = true
    options.focus(target)
  }

  return {
    open(key) {
      if (disposed) return
      target = key
      delivered = false
      isShown = false
      laid = new Set()
    },
    shown() {
      if (disposed) return
      isShown = true
      tryDeliver()
    },
    laidOut(key) {
      if (disposed) return
      laid.add(key)
      tryDeliver()
    },
    retarget(key) {
      // Only while something is still pending: a retarget after delivery would
      // move focus out from under someone already reading.
      if (disposed || delivered || target === null) return
      target = key
      tryDeliver()
    },
    close() {
      target = null
      isShown = false
      laid = new Set()
      delivered = false
    },
    dispose() {
      disposed = true
      target = null
    },
    get pending() {
      return target === null || delivered ? null : { key: target }
    },
  }
}
