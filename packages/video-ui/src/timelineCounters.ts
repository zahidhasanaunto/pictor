/**
 * What the timeline is doing, counted — and only in a build that asked.
 *
 * ## Why a constant rather than a flag
 *
 * The interesting counters live in a worklet that runs every frame. A runtime
 * check there is a branch per frame on the UI thread, and an *object* read is
 * worse: a shared value dereferenced sixty times a second to decide not to
 * count. So the switch is a module constant, `false` in the committed tree,
 * flipped only in a harness build. Every mutation site is guarded by it, which
 * makes the guard something a minifier can fold away and a source test can
 * check.
 *
 * This is the same shape as the native `Diagnostics.ENABLED` boundary, and for
 * the same reason: "the production path does not call it" is a claim about one
 * file, while a constant is a claim about the build.
 *
 * ## What is counted
 *
 * Enough to answer the questions a heap range cannot. A plateau at 114 MB says
 * nothing about whether the mounted strips are bounded — the cache could be
 * evicting exactly as fast as a leak grows. Counting the resources separately
 * is what distinguishes "bounded" from "coincidentally flat".
 *
 * @experimental
 */

/**
 * Whether the counters do anything.
 *
 * **Committed as `false`.** A harness build flips it; nothing at runtime can.
 *
 * @experimental
 */
export const TIMELINE_DIAGNOSTICS = false

/** @experimental */
export interface TimelineCounters {
  /** Visibility evaluations on the UI runtime. One per frame while animating. */
  evaluations: number
  /** Crossings to JavaScript. Should track window changes, not frames. */
  publications: number
  /** Committed windows whose extents generation differed from the last. */
  generations: number
  /** Filmstrips currently mounted, and the most ever at once. */
  strips: number
  stripsPeak: number
  /** Tiles the window named, and the most ever at once. */
  tiles: number
  tilesPeak: number
  /** Thumbnail requests in flight, and the most ever at once. */
  decodes: number
  decodesPeak: number
  /** Provider cache: entries held, hits served, entries evicted. */
  cacheEntries: number
  cacheEntriesPeak: number
  cacheHits: number
  cacheEvictions: number
  /** Completions discarded because their generation had retired. */
  lateRejections: number
  /** Clips pinned regardless of position, and the most ever at once. */
  pins: number
  pinsPeak: number
  /** Publications whose window could not fit every visible clip. */
  budgetExceededFrames: number
  /** Programmatic reveals that expired at their deadline instead of arriving. */
  revealTimeouts: number
}

const zero = (): TimelineCounters => ({
  evaluations: 0,
  publications: 0,
  generations: 0,
  strips: 0,
  stripsPeak: 0,
  tiles: 0,
  tilesPeak: 0,
  decodes: 0,
  decodesPeak: 0,
  cacheEntries: 0,
  cacheEntriesPeak: 0,
  cacheHits: 0,
  cacheEvictions: 0,
  lateRejections: 0,
  pins: 0,
  pinsPeak: 0,
  budgetExceededFrames: 0,
  revealTimeouts: 0,
})

/**
 * Evaluations, counted where they happen.
 *
 * A shared value rather than a field on {@link timelineCounters}, because a
 * worklet that writes to a captured plain object writes to the UI runtime's own
 * copy — the increments never reach JavaScript, and the counter reads zero
 * however many frames ran. Measured exactly that way before this existed.
 *
 * A per-frame shared-value write is a real cost, which is why it is behind the
 * constant: a production build has neither the write nor the value.
 *
 * @experimental
 */
export interface EvaluationCounter {
  value: number
}

/**
 * The counters, as one mutable record.
 *
 * A plain object rather than a store: it is written from a worklet and from
 * React, and anything with a subscription would make the diagnostics themselves
 * a source of renders — which is the measurement changing the thing measured.
 *
 * @experimental
 */
export const timelineCounters: TimelineCounters = zero()

/**
 * Zero the totals and the peaks, but not the live levels.
 *
 * A level is how many things exist *now*; resetting it while strips are mounted
 * makes the next unmount decrement from zero, and the counter goes negative.
 * Measured: `strips=-1` after resetting between traversals, which is a defect in
 * the instrument rather than in the timeline.
 *
 * @experimental
 */
export function resetTimelineCounters(): void {
  const live = {
    strips: timelineCounters.strips,
    tiles: timelineCounters.tiles,
    decodes: timelineCounters.decodes,
    cacheEntries: timelineCounters.cacheEntries,
    pins: timelineCounters.pins,
  }
  Object.assign(timelineCounters, zero(), live, {
    // Peaks restart from what is live, not from zero: a peak below the current
    // level would be a lie the moment it was read.
    stripsPeak: live.strips,
    tilesPeak: live.tiles,
    decodesPeak: live.decodes,
    cacheEntriesPeak: live.cacheEntries,
    pinsPeak: live.pins,
  })
}

/**
 * Add to a counter and keep its peak.
 *
 * `strips`, `tiles`, `decodes`, `cacheEntries` and `pins` are levels rather than
 * totals — what matters is the most that were ever live at once, because that is
 * what "bounded" means for a resource.
 *
 * @experimental
 */
export function countLevel(
  key: 'strips' | 'tiles' | 'decodes' | 'cacheEntries' | 'pins',
  delta: number,
): void {
  if (!TIMELINE_DIAGNOSTICS) return
  timelineCounters[key] += delta
  const peak = `${key}Peak` as 'stripsPeak' | 'tilesPeak' | 'decodesPeak' | 'cacheEntriesPeak' | 'pinsPeak'
  if (timelineCounters[key] > timelineCounters[peak]) {
    timelineCounters[peak] = timelineCounters[key]
  }
}

/**
 * Set a level outright, keeping its peak.
 *
 * For a level the caller knows absolutely rather than by delta — the tile count
 * arrives as a whole window. A separate helper so the peak bookkeeping stays
 * next to its guard rather than trailing three lines below it.
 *
 * @experimental
 */
export function setLevel(key: 'strips' | 'tiles' | 'decodes' | 'cacheEntries' | 'pins', value: number): void {
  if (!TIMELINE_DIAGNOSTICS) return
  timelineCounters[key] = value
  const peak = `${key}Peak` as 'stripsPeak' | 'tilesPeak' | 'decodesPeak' | 'cacheEntriesPeak' | 'pinsPeak'
  if (value > timelineCounters[peak]) timelineCounters[peak] = value
}

/** @experimental */
export function countEvent(
  key:
    | 'evaluations'
    | 'publications'
    | 'generations'
    | 'cacheHits'
    | 'cacheEvictions'
    | 'lateRejections'
    | 'budgetExceededFrames'
    | 'revealTimeouts',
): void {
  if (!TIMELINE_DIAGNOSTICS) return
  timelineCounters[key] += 1
}
