import { clampMicros, type Micros } from '@pictor-sdk/video-core'
import { countEvent } from './timelineCounters'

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
 * ## Deadlines, in time rather than in samples
 *
 * A pending epoch that never converges freezes the clock, so it has to expire.
 * The expiry is measured on an **injected monotonic clock**, not by counting
 * rejected samples: sample count is the poll rate in disguise, so a 10 Hz player
 * and a 60 Hz one would wait six times as long as each other for the same
 * failure. What a person experiences is the second the picture stopped moving,
 * and that is what {@link REVEAL_DEADLINE_MS} bounds.
 *
 * At the deadline the coordinator resynchronises the store and the clock to the
 * player's latest observed position and counts a `revealTimeouts` event. It
 * does not hand that sample back through the ordinary path — a snap-back and an
 * arrival are different events, and only one of them is a bug.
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
 * How long a reveal may stay pending before the filter gives up, in
 * milliseconds.
 *
 * A pending epoch that never converges would freeze the clock, because
 * `MAX_AHEAD_MS` stops the UI-thread playhead 150 ms past an anchor it is no
 * longer allowed to replace. That happens for ordinary reasons — a seek the
 * player declined, a source that failed to open — and the honest response is to
 * stop pretending the seek is in flight and resynchronise to wherever the player
 * actually is.
 *
 * ## Where the number comes from, and what it is not
 *
 * `RECOVERY_GRACE_MS` is 1500, and `docs/research/media3-mapping.md` records
 * that window as **too short for a seek**: the frame-interval tail widened
 * across one (p95 38.0 → 49.3 ms, max 44.3 → 61.0 ms) and post-seek convergence
 * was left unresolved. So 1500 ms is a measured *lower* bound on how long a seek
 * may take to settle, and this is twice it.
 *
 * It is not a measured worst case. Nobody has yet timed a Media3 seek to
 * convergence on this hardware, so unlike `STALL_GRACE_MS` — which is 3.4× a
 * measured 2046 ms — this multiple is applied to a lower bound and buys margin
 * rather than proving sufficiency. It is deliberately generous: the cost of
 * being too long is a frozen playhead on a failure path, and the cost of being
 * too short is snapping back to the pre-seek position on a healthy one.
 *
 * @experimental
 */
export const REVEAL_DEADLINE_MS = 3_000

/**
 * A monotonic millisecond reading, where one is available.
 *
 * `performance.now` is monotonic and is what the deadline wants; `Date.now` is
 * not, and a clock that can step backwards would let a reveal expire early or
 * never expire at all. React Native has provided `performance.now` since 0.71,
 * but a bare JSC runtime or a test environment may not, so this falls back
 * rather than throwing — the fallback is worse under a clock change and correct
 * the rest of the time, which beats no deadline.
 *
 * @experimental
 */
export function monotonicNow(): number {
  const perf = (globalThis as { performance?: { now?: () => number } }).performance
  return typeof perf?.now === 'function' ? perf.now() : Date.now()
}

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
  /**
   * Monotonic milliseconds.
   *
   * Injected, and monotonic on purpose. The deadline has to depend on elapsed
   * time rather than on how many samples happened to arrive — a player polled
   * at 10 Hz and one polled at 60 Hz must give up at the same moment, and a
   * wall clock that a timezone change or an NTP correction can move backwards
   * would let a reveal expire early or never.
   */
  now(): number
  /**
   * The effective playback rate, if the host knows it.
   *
   * Only used to widen the forward half of the convergence window while
   * playing: a player that arrives and keeps going is further along by the time
   * it is next asked. Defaults to 1.
   */
  rate?(): number
  toleranceUs?: number
  deadlineMs?: number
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
  /** When the seek was issued, on the injected monotonic clock. */
  issuedAtMs: number
  /** When this reveal stops waiting. A newer reveal replaces it. */
  deadlineAtMs: number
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
  /**
   * How many reveals have expired at their deadline.
   *
   * Kept unconditionally because it is one increment on a path that only runs
   * when something went wrong; the *named* event goes to the diagnostics
   * channel, which is compile-time folded away. This is what a test asserts on.
   */
  readonly timeouts: number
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
  const deadlineMs = options.deadlineMs ?? REVEAL_DEADLINE_MS

  let epoch = 0
  let pending: PendingReveal | null = null
  let timeouts = 0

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
    // A newer reveal replaces the older one's deadline along with its epoch.
    // Inheriting the old deadline would let the second of two quick selections
    // expire on the first one's clock, which is a timeout nothing asked for.
    const issuedAtMs = options.now()
    pending = { epoch, clipId, timeUs, issuedAtMs, deadlineAtMs: issuedAtMs + deadlineMs }
    // Clock first: it is what the canvas is drawn from, so the reveal is
    // visible on the next frame rather than on the next player sample.
    options.targets.setClock(timeUs)
    options.targets.seekStore(timeUs)
    options.targets.seekPlayer(timeUs)
    return pending
  }

  /**
   * Whether a sample says the player has arrived.
   *
   * Asymmetric, because the two directions mean different things. Behind the
   * target is the pre-seek position still being reported, and it is always
   * rejected. Ahead of it is a player that arrived and kept playing, which is
   * arrival — so the forward half of the window grows with elapsed time at the
   * playback rate, and the backward half never does.
   *
   * A symmetric window would have failed exactly the case the epoch exists for:
   * a reveal *backwards* — clip 4 to clip 1 — leaves the stale samples far
   * ahead of the target, and "close enough on either side" would have believed
   * them immediately.
   */
  const arrived = (sampleUs: Micros, at: PendingReveal, nowMs: number): boolean => {
    if (sampleUs < at.timeUs - tolerance) return false
    const elapsedMs = Math.max(0, nowMs - at.issuedAtMs)
    const rate = Math.max(1, options.rate?.() ?? 1)
    return sampleUs <= at.timeUs + tolerance + elapsedMs * 1000 * rate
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
        return { status: 'discarded' }
      }
      if (timeUs === pending.timeUs) return { status: 'unchanged' }
      const { epoch: at } = issue(pending.clipId, timeUs)
      return { status: 'moved', epoch: at, timeUs }
    },

    accept(sampleUs) {
      /*
        No position means nothing to resynchronise to, so the deadline is not
        evaluated here. A player that has stopped answering entirely leaves the
        epoch pending until it answers again, which is the only moment the
        resynchronisation could name a position anyway.
      */
      if (sampleUs === null) return null
      if (pending === null) return sampleUs
      const nowMs = options.now()
      if (arrived(sampleUs, pending, nowMs)) {
        // The epoch retires and the player is believed again.
        pending = null
        return sampleUs
      }
      if (nowMs < pending.deadlineAtMs) return null
      /*
        Expired. Give up rather than freeze.

        A seek the player never honoured would otherwise hold the clock still
        for as long as the editor is open — `MAX_AHEAD_MS` stops the UI-thread
        playhead 150 ms past an anchor nothing is allowed to replace.

        The resynchronisation is explicit rather than a return of this sample
        through the ordinary path. Those are different events: one is "the seek
        arrived", the other is "the seek did not, and here is where the player
        actually is". Letting the second wear the first's clothes is what would
        make a silent snap-back look like convergence in every future
        investigation.
      */
      timeouts += 1
      countEvent('revealTimeouts')
      pending = null
      // Store and clock only. The player is already at this position — that is
      // where the number came from — and it is neither played, paused, nor sent
      // a command, so no history is written and the transport does not move.
      options.targets.setClock(sampleUs)
      options.targets.seekStore(sampleUs)
      return null
    },

    get pending() {
      return pending
    },
    get epoch() {
      return epoch
    },
    get timeouts() {
      return timeouts
    },
  }
}
