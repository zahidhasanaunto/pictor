/**
 * Deciding when playback has settled, instead of assuming it after a timeout.
 *
 * The first attempt excluded a fixed 1.5 s after every transition. That is a
 * guess in both directions: too short for a seek, whose tail leaked into the
 * steady figures, and too long for a rate change that settles immediately. It
 * also hides the thing worth knowing — how long recovery actually took.
 *
 * So a transition opens a phase, and the phase closes when the offsets say so:
 * [CONVERGED_RUN] consecutive samples inside the expected bound. The recovery
 * duration and the worst offset seen on the way are kept, because a transient
 * that is excluded but not reported is a failure nobody can see.
 *
 * [MAX_RECOVERY_SAMPLES] is a safety net, not a policy. A phase that never
 * converges is closed anyway and marked, so a permanent failure surfaces as a
 * failure instead of an ever-growing exclusion window.
 *
 * Pure, so the rule is tested rather than trusted.
 *
 * @experimental
 */

/** What kind of transition opened a phase. Steady is the absence of one. */
export type Phase =
  | 'steady'
  | 'startup'
  | 'seek'
  | 'source'
  | 'pauseResume'
  | 'rateChange'

/**
 * Consecutive in-bound samples that end a transient.
 *
 * Eight at 30 fps is about a quarter second of agreement — long enough that a
 * single lucky frame cannot close a phase, short enough to measure recovery
 * rather than round it up.
 */
export const CONVERGED_RUN = 8

/** A phase is closed after this many samples whatever they say. */
export const MAX_RECOVERY_SAMPLES = 600

export interface PhaseState {
  phase: Phase
  /** Offsets collected while this phase was open. */
  samples: number[]
  /** Consecutive in-bound samples so far. */
  run: number
  /** Worst absolute offset seen during the transient, in microseconds. */
  worstUs: number
  /** Samples taken before it converged. */
  recoverySamples: number
  /** True once converged; further samples belong to steady state. */
  converged: boolean
  /** True when the safety net closed it instead of convergence. */
  timedOut: boolean
}

export function beginPhase(phase: Phase): PhaseState {
  return {
    phase,
    samples: [],
    run: 0,
    worstUs: 0,
    recoverySamples: 0,
    converged: phase === 'steady',
    timedOut: false,
  }
}

/**
 * Feed one offset. Returns the updated phase and where the sample belongs.
 *
 * A sample taken while a transient is open belongs to that transient, never to
 * steady state — merging them would report the transitions as if they were
 * playback.
 */
export function observe(
  state: PhaseState,
  offsetUs: number,
  boundUs: number,
): { state: PhaseState; bucket: Phase } {
  if (state.converged) {
    return { state, bucket: 'steady' }
  }

  const magnitude = Math.abs(offsetUs)
  const next: PhaseState = {
    ...state,
    samples: [...state.samples, offsetUs],
    recoverySamples: state.recoverySamples + 1,
    worstUs: Math.max(state.worstUs, magnitude),
    run: magnitude <= boundUs ? state.run + 1 : 0,
  }

  if (next.run >= CONVERGED_RUN) {
    next.converged = true
  } else if (next.recoverySamples >= MAX_RECOVERY_SAMPLES) {
    // Closed by the safety net. Marked, so it reads as a failure to converge
    // rather than quietly becoming steady state.
    next.converged = true
    next.timedOut = true
  }

  return { state: next, bucket: state.phase }
}

/** How long recovery took, in frames, or null while still recovering. */
export function recoveryFrames(state: PhaseState): number | null {
  return state.converged ? state.recoverySamples : null
}
