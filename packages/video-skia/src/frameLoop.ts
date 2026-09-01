/**
 * When the UI-runtime frame callback should be running.
 *
 * The callback is the *consumer* half of the pipeline: it calls `updateTexImage`
 * and rebinds the `SkImage`. Its lifecycle is completely separate from the
 * surface's, and conflating the two hides a whole class of fault — a live
 * surface with a dead consumer looks exactly like a live consumer with a dead
 * surface, from the outside. Both are "the preview is black".
 *
 * The counters are what tell them apart:
 *
 * | display ticks | availability | meaning |
 * | --- | --- | --- |
 * | rising | rising | healthy |
 * | **flat** | rising | the consumer stopped — this module's problem |
 * | rising | **flat** | frames are not arriving — the producer or the listener |
 * | flat | flat | nothing is playing, or the surface is gone |
 *
 * ## Level-triggered
 *
 * The condition is a *predicate over current state*, not a sequence of events.
 * `useFrameCallback(fn, true)` starts the loop once, at mount; nothing restarts
 * it. Backgrounding for the system picker stops the UI runtime's rendering, and
 * on return the callback stays stopped — so Media3 plays, `onFrameAvailable`
 * fires, and nothing consumes any of it, with no error anywhere. Asking "should
 * it be running *now*" on every relevant change makes the answer self-correcting
 * rather than dependent on having observed the right event.
 *
 * Arming is idempotent: `setActive(true)` on a running loop is a no-op, so it is
 * safe to answer the question as often as it is asked.
 *
 * @experimental
 */

/** Everything the decision depends on. @experimental */
export interface FrameLoopConditions {
  /** The app is in the foreground. A background UI runtime does not render. */
  foreground: boolean
  /** The canvas is mounted, so there is somewhere for a frame to go. */
  mounted: boolean
  /** The live surface generation. 0 means there is nothing to consume from. */
  surfaceGeneration: number
  /** The host's own switch. */
  enabled: boolean
}

/**
 * Whether the frame callback should be running right now.
 *
 * @experimental
 */
export function frameLoopShouldRun(conditions: FrameLoopConditions): boolean {
  'worklet'
  return (
    conditions.enabled &&
    conditions.foreground &&
    conditions.mounted &&
    conditions.surfaceGeneration > 0
  )
}

/**
 * Counters that separate the consumer from the producer.
 *
 * Deliberately not one "frames" number. A single counter cannot answer *which
 * half* stopped, and answering that from a screen recording is the difference
 * between a ten-minute diagnosis and an afternoon.
 *
 * @experimental
 */
export interface FrameLoopCounters {
  /** UI display-frame callbacks entered. The consumer's own heartbeat. */
  displayTicks: number
  /** Ticks that found a new frame and consumed it. */
  availabilityConsumed: number
  /** Ticks that ran with nothing new waiting. Normal and expected. */
  idleTicks: number
  /** Times the loop was armed. Rises on every foreground; should stay small. */
  arms: number
  /** Times it was stopped. */
  disarms: number
}

/** @experimental */
export function emptyFrameLoopCounters(): FrameLoopCounters {
  return { displayTicks: 0, availabilityConsumed: 0, idleTicks: 0, arms: 0, disarms: 0 }
}

/**
 * What a change in conditions means for a loop in a given state.
 *
 * Returns null when nothing should happen — which is the common case, and the
 * reason arming can be re-evaluated on every render without cost.
 *
 * @experimental
 */
export function frameLoopTransition(
  running: boolean,
  conditions: FrameLoopConditions,
): 'arm' | 'disarm' | null {
  const wanted = frameLoopShouldRun(conditions)
  if (wanted === running) return null
  return wanted ? 'arm' : 'disarm'
}

/**
 * One consistent reading of a tick's accounting.
 *
 * The three counters were read separately by the overlay — three `.value`
 * accesses on the JS thread while the worklet incremented them — so a tick
 * landing between the first and the third made the sum disagree with itself.
 * `inv BROKEN` then fired for a loop that was accounting correctly, which is a
 * diagnostic accusing the code of its own defect.
 *
 * Written as a single object assignment from inside the worklet, at the top of
 * the *following* tick. By then the previous tick has run to completion through
 * whichever branch it took, so the three numbers describe one finished unit of
 * work rather than a moment in the middle of one.
 *
 * @experimental
 */
export interface TickAccounting {
  displayTicks: number
  latchAttempted: number
  idleTicks: number
  /** Ticks that reached neither a latch attempt nor an idle reason. */
  unaccounted: number
}

/** @experimental */
export function emptyTickAccounting(): TickAccounting {
  'worklet'
  return { displayTicks: 0, latchAttempted: 0, idleTicks: 0, unaccounted: 0 }
}

/**
 * Whether every tick so far is accounted for.
 *
 * The invariant: a display tick either attempted a latch or recorded exactly one
 * reason for not doing so. A shortfall means a branch returns without counting —
 * a real hole, and the thing this check exists to catch.
 *
 * Taken over one snapshot rather than three live reads, so it can only be false
 * because the accounting is wrong.
 *
 * @experimental
 */
export function tickAccountingHolds(accounting: TickAccounting): boolean {
  'worklet'
  return accounting.latchAttempted + accounting.idleTicks === accounting.displayTicks
}

/**
 * How many ticks are unexplained.
 *
 * Zero when the invariant holds. Positive is the count of ticks that fell
 * through every branch without saying why — which is exactly what a new `return`
 * added to the tick body without a counter beside it would produce.
 *
 * @experimental
 */
export function unaccountedTicks(accounting: TickAccounting): number {
  'worklet'
  const explained = accounting.latchAttempted + accounting.idleTicks
  const missing = accounting.displayTicks - explained
  return missing > 0 ? missing : 0
}
