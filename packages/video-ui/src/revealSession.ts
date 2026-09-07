import { clampMicros, type Micros } from '@pictor/video-core'

/**
 * One programmatic seek, applied everywhere the playhead is represented.
 *
 * ## Why this exists
 *
 * Selecting a clip in the accessible list moved the store's playhead and
 * nothing else, so the canvas never scrolled: it is drawn from the animated
 * clock, and a store write does not reach it. Measured on a Pixel 7 — clip 3
 * was selected, its trim draft was accepted with the right index, and the only
 * clip node on screen was clip 1. A reveal that leaves the revealed thing off
 * screen is worse than no reveal, and for a screen reader it is a selection the
 * person cannot then look at.
 *
 * The playhead has three representations — the store's `playheadUs`, the UI
 * runtime's clock, and the player's own position — and each exists for a
 * reason. What was missing was a single operation that puts all three on the
 * same instant. This is that operation, and it is the only place a programmatic
 * seek is composed.
 *
 * ## Not a second source of arithmetic
 *
 * It computes no times. The caller supplies the clip's start from `layout()`,
 * the clamp is `clampMicros` against the project's own duration, and the
 * player's window mapping stays in the adapter. What this owns is *ordering*:
 * one clamp, one epoch, three writes, and a rule for which player samples may
 * be believed afterwards.
 *
 * ## Epochs
 *
 * A player answers where it is roughly ten times a second, and for a few
 * hundred milliseconds after a seek it is still answering from where it was.
 * Feeding those samples to the clock drags the picture back to the previous
 * clip after the reveal has already landed — the reveal appears to work and
 * then undo itself.
 *
 * So every reveal takes an epoch, and while one is pending the samples are
 * filtered rather than trusted: only a sample that has converged on the target
 * is believed, and convergence retires the epoch. A newer reveal supersedes an
 * older one by taking a higher epoch, which is what makes a rapid sequence of
 * selections finish on the last one rather than on whichever seek settled last.
 *
 * ## What it deliberately cannot do
 *
 * Start or stop playback. A reveal preserves whatever transport state it found,
 * so the coordinator is given no `play` and no `pause` to call — the guarantee
 * is structural rather than a rule someone has to remember.
 *
 * It also issues no commands, so it cannot write history. Navigation is not an
 * edit, and Undo after selecting a clip must still undo the last real edit.
 *
 * @experimental
 */

/**
 * How close a player sample must be to the target to count as arrival.
 *
 * An exact seek lands within a frame; the sample that reports it was taken up
 * to a poll interval later, and playback may legitimately have advanced in
 * between. A hundred milliseconds covers both while still rejecting a sample
 * from a different clip, which is the case that matters — those are seconds
 * away, not milliseconds.
 *
 * @experimental
 */
export const REVEAL_TOLERANCE_US = 100_000

/**
 * How many samples may be rejected before the filter gives up and believes one.
 *
 * A pending epoch that never converges would freeze the clock. That happens for
 * ordinary reasons — a seek the player declined, a source that failed to open —
 * and the honest response is to stop pretending the seek is still in flight and
 * follow the player again. At the default ten-hertz poll this is a little under
 * a second.
 *
 * @experimental
 */
export const REVEAL_MAX_STALE_SAMPLES = 8

/**
 * The three places a playhead lives, as three writes.
 *
 * Separate rather than one callback so a test can prove all three were written
 * with the same number, which is the whole claim.
 *
 * @experimental
 */
export interface RevealTargets {
  /** The store's playhead. Not undoable, and must not dispatch a command. */
  seekStore(timeUs: Micros): void
  /** The UI-runtime clock, without waiting for the next sample. */
  setClock(timeUs: Micros): void
  /** The player, in project time. The adapter maps it to a window. */
  seekPlayer(timeUs: Micros): void
}

/** @experimental */
export interface RevealCoordinatorOptions {
  targets: RevealTargets
  /**
   * Where a clip starts in project time, or `null` if it is no longer there.
   *
   * Asked again at revision time, so a clip that moved is followed and a clip
   * that was deleted is discarded. Identity, never an index.
   */
  startOf(clipId: string): Micros | null
  /** The timeline's length now, for the single clamp. */
  durationUs(): Micros
  toleranceUs?: number
  maxStaleSamples?: number
}

/** What a reveal did. @experimental */
export type RevealOutcome =
  | { status: 'revealed'; epoch: number; timeUs: Micros }
  /** The clip is not in the project, so there is nothing to reveal. */
  | { status: 'unknown clip' }

/** What re-resolving a pending reveal did. @experimental */
export type RevealRevision =
  | { status: 'idle' }
  /** The clip is still where the pending seek put it. */
  | { status: 'unchanged' }
  /** The clip moved, so the seek was re-issued at a new epoch. */
  | { status: 'moved'; epoch: number; timeUs: Micros }
  /** The clip is gone. The pending epoch was dropped and nothing was seeked. */
  | { status: 'discarded' }

/** @experimental */
export interface PendingReveal {
  epoch: number
  clipId: string
  timeUs: Micros
}

/** @experimental */
export interface RevealCoordinator {
  /**
   * Put every representation of the playhead at this clip's start.
   *
   * Applied synchronously, so a selection followed immediately by closing the
   * list has already been honoured by the time the list closes. Nothing about
   * the reveal waits for a dismissal.
   */
  reveal(clipId: string): RevealOutcome
  /**
   * Re-resolve a pending reveal against the project as it is now.
   *
   * Call it when the project changes. A clip that was reordered is followed to
   * its new start; a clip that was deleted takes its pending epoch with it.
   */
  revise(): RevealRevision
  /**
   * Decide whether a player sample may be believed.
   *
   * Returns the sample to use, or `null` to ignore this one. While a reveal is
   * pending, everything that has not converged on the target is ignored — that
   * is the whole point of the epoch.
   */
  accept(sampleUs: Micros | null): Micros | null
  /** The reveal in flight, if any. */
  readonly pending: PendingReveal | null
  /** The last epoch issued. Monotonic. */
  readonly epoch: number
}

/**
 * Build the coordinator.
 *
 * Plain object rather than a hook: it is called from a callback, from an effect
 * and from the sampler, and none of those want a re-render when a seek settles.
 *
 * @experimental
 */
export function createRevealCoordinator(
  options: RevealCoordinatorOptions,
): RevealCoordinator {
  const tolerance = options.toleranceUs ?? REVEAL_TOLERANCE_US
  const maxStale = options.maxStaleSamples ?? REVEAL_MAX_STALE_SAMPLES

  let epoch = 0
  let pending: PendingReveal | null = null
  let stale = 0

  /**
   * The one clamp.
   *
   * Every consumer gets the clamped number, including the player. Letting the
   * store clamp on its own would leave the clock and the player on the raw
   * value, and the three would disagree by exactly the overshoot.
   */
  const resolve = (clipId: string): Micros | null => {
    const start = options.startOf(clipId)
    if (start === null || !Number.isFinite(start)) return null
    return clampMicros(Math.round(start), 0, options.durationUs())
  }

  const issue = (clipId: string, timeUs: Micros): PendingReveal => {
    epoch += 1
    pending = { epoch, clipId, timeUs }
    stale = 0
    // Clock first: it is what the canvas is drawn from, so the reveal is
    // visible on the next frame rather than on the next player sample.
    options.targets.setClock(timeUs)
    options.targets.seekStore(timeUs)
    options.targets.seekPlayer(timeUs)
    return pending
  }

  return {
    reveal(clipId) {
      const timeUs = resolve(clipId)
      if (timeUs === null) return { status: 'unknown clip' }
      const { epoch: at } = issue(clipId, timeUs)
      return { status: 'revealed', epoch: at, timeUs }
    },

    revise() {
      if (pending === null) return { status: 'idle' }
      const timeUs = resolve(pending.clipId)
      /*
        Resolved against identity, never against the index the reveal was
        issued at. A clip that was reordered under a pending seek would
        otherwise land the playhead wherever some *other* clip now begins,
        which is a wrong position that looks like a working reveal.
      */
      if (timeUs === null) {
        pending = null
        stale = 0
        return { status: 'discarded' }
      }
      if (timeUs === pending.timeUs) return { status: 'unchanged' }
      const { epoch: at } = issue(pending.clipId, timeUs)
      return { status: 'moved', epoch: at, timeUs }
    },

    accept(sampleUs) {
      if (sampleUs === null) return null
      if (pending === null) return sampleUs
      if (Math.abs(sampleUs - pending.timeUs) <= tolerance) {
        // Arrived. The epoch retires and the player is believed again.
        pending = null
        stale = 0
        return sampleUs
      }
      stale += 1
      if (stale > maxStale) {
        /*
          Give up rather than freeze.

          A seek the player never honoured would otherwise hold the clock still
          for as long as the editor is open. Following a player that is
          demonstrably somewhere else is wrong, but it is visibly wrong, and a
          frozen playhead is not.
        */
        pending = null
        stale = 0
        return sampleUs
      }
      return null
    },

    get pending() {
      return pending
    },
    get epoch() {
      return epoch
    },
  }
}
