/**
 * Coordinates the settle animation and the single document write that follows
 * it.
 *
 * Committing *while* the animation runs is the trap: the commit changes the
 * document, which re-seeds the live shared values from the committed
 * transform, which cancels the animation that was still running. So the commit
 * has to happen when the animation reports completion, not when it is started.
 *
 * Kept pure — the animator and the commit are injected — so the ordering rules
 * below are unit-testable without Reanimated:
 *
 * - a settle commits exactly once, when its animation finishes;
 * - an animation that is interrupted commits nothing;
 * - a newer settle supersedes an older one, so a late completion from the
 *   superseded animation cannot commit stale values;
 * - `cancel()` (tool dismissed, unmount) prevents any pending commit.
 */
export interface SettleAnimation {
  /** Run the animation; call `done(true)` on completion, `done(false)` if interrupted. */
  (done: (finished: boolean) => void): void
}

export interface SettleCoordinator<T> {
  /** Animate toward `target`, committing it when the animation completes. */
  settle(target: T, animate: SettleAnimation): void
  /** Abandon any settle in flight without committing. */
  cancel(): void
  /** True while an animation is running and its commit is still pending. */
  isSettling(): boolean
}

export function createSettleCoordinator<T>(commit: (target: T) => void): SettleCoordinator<T> {
  // Monotonic token: only the newest settle may commit. Cancelling bumps it too,
  // so a completion callback that arrives afterwards is ignored.
  let generation = 0
  let settling = false

  return {
    settle(target, animate) {
      generation += 1
      const mine = generation
      settling = true
      animate((finished) => {
        if (mine !== generation) return // superseded, cancelled, or already resolved
        generation += 1 // one completion per settle, whatever the animator does
        settling = false
        if (finished) commit(target)
      })
    },

    cancel() {
      generation += 1
      settling = false
    },

    isSettling() {
      return settling
    },
  }
}
