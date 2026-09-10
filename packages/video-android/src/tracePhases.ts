import type { TraceEvent } from './previewTrace'

/**
 * The offset, segmented by the marks a gate put in the run.
 *
 * ## Why a whole-run summary is not enough
 *
 * `summariseOffsets` answers "how bad did it get", and a gate needs "where".
 * Measured on a Pixel 7, a run whose worst excursion was 266 ms spent every
 * moment between its transitions inside ±40 ms: the whole-run worst described
 * three settling transients and nothing else, and a single number cannot tell
 * that from a steady 266 ms error. They are not the same defect and they do not
 * have the same fix.
 *
 * So a run is cut at its marks, and each segment is summarised on its own. The
 * gate verdict is still the run's worst — this localises a failure, it does not
 * soften one.
 *
 * ## Fresh and stale are reported, never traded
 *
 * A stale presented frame is what a person actually sees, so its offset is real
 * and is counted in `worstAbsUs`. But a stale frame's offset grows purely
 * because audio advanced while the picture did not, which is a different fault
 * from two clocks disagreeing — so `freshWorstAbsUs` is reported beside it
 * rather than instead of it. Neither is allowed to stand alone: quoting only
 * the fresh figure is how a run with a nine-second frozen picture passes a
 * synchronisation gate.
 *
 * @experimental
 */
export interface PhaseSummary {
  /** The mark that opened this segment, or `'start'` before the first one. */
  label: string
  index: number
  /** Samples in the segment, whatever their state. */
  samples: number
  /** Samples with both players playing — the only ones an offset means anything for. */
  playingSamples: number
  /** Of those, the ones whose presented frame had advanced. */
  freshPlayingSamples: number
  stalePlayingSamples: number
  /** The longest unbroken run of stale samples, in samples. */
  longestStaleRun: number
  minUs: number
  maxUs: number
  meanUs: number
  /** Worst absolute offset over every playing sample, stale included. */
  worstAbsUs: number
  /** Worst over fresh samples only. Reported beside `worstAbsUs`, never instead. */
  freshWorstAbsUs: number
  /** Playing samples outside the tolerance. */
  overToleranceSamples: number
  /**
   * How long the segment took to come inside tolerance and stay there.
   *
   * `-1` when it never did, which is the difference between a transient and a
   * failure that happens to start at a transition. Measured from the segment's
   * first playing sample, so it is a settling time rather than a wall clock.
   */
  settledAfterUs: number
}

/** @experimental */
export interface PhaseReport {
  toleranceUs: number
  phases: PhaseSummary[]
  /** The run's worst, over every phase. This is the gate. */
  worstAbsUs: number
  freshWorstAbsUs: number
  overToleranceSamples: number
  /** Whether every playing sample in the run was inside tolerance. */
  pass: boolean
}

/**
 * The prefix a gate's own marks carry.
 *
 * Every mark is recorded as a `mark` event carrying its label, and the trace is
 * also full of system events — holds, releases, drift corrections, transport
 * transitions. Cutting on "not a sample" would start a new phase at every one
 * of those, and cutting on every mark would let an ad-hoc label reshape a gate's
 * phases. So only marks whose label carries this prefix cut the run.
 *
 * @experimental
 */
export const PHASE_MARK_PREFIX = 'phase:'

function num(v: unknown): number {
  return typeof v === 'number' ? v : Number(v)
}

function empty(label: string, index: number): PhaseSummary {
  return {
    label,
    index,
    samples: 0,
    playingSamples: 0,
    freshPlayingSamples: 0,
    stalePlayingSamples: 0,
    longestStaleRun: 0,
    minUs: 0,
    maxUs: 0,
    meanUs: 0,
    worstAbsUs: 0,
    freshWorstAbsUs: 0,
    overToleranceSamples: 0,
    settledAfterUs: 0,
  }
}

/**
 * Summarise a drained run, cut at its mark events.
 *
 * @experimental
 */
export function summarisePhases(
  events: readonly TraceEvent[],
  toleranceUs: number,
): PhaseReport {
  const phases: PhaseSummary[] = []
  let current = empty('start', 0)
  // Accumulators kept outside the summary so the published shape stays plain
  // data — a gate serialises this straight into a log line.
  let sum = 0
  let staleRun = 0
  let firstPlayingNs = 0
  let lastOverNs = 0
  let sawPlaying = false
  let stillOver = false

  const close = () => {
    current.meanUs = current.playingSamples > 0 ? Math.round(sum / current.playingSamples) : 0
    /*
      Settling is measured to the *last* excursion, not the first return.

      A transient that goes out, comes back and goes out again has not settled
      at the first return, and reporting that would turn the worst case into the
      best-looking number available. -1 for a phase still outside tolerance at
      its final sample: that is not a transient at all.
    */
    current.settledAfterUs =
      current.overToleranceSamples === 0
        ? 0
        : stillOver
          ? -1
          : Math.round((lastOverNs - firstPlayingNs) / 1000)
    phases.push(current)
    sum = 0
    staleRun = 0
    firstPlayingNs = 0
    lastOverNs = 0
    sawPlaying = false
    stillOver = false
  }

  for (const e of events) {
    if (e.type !== 'sample') {
      const label = e.type === 'mark' ? String(e.v.label ?? '') : ''
      if (label.startsWith(PHASE_MARK_PREFIX)) {
        close()
        current = empty(label.slice(PHASE_MARK_PREFIX.length), phases.length)
      }
      continue
    }
    current.samples += 1
    if (e.v.videoPlaying !== true || e.v.audioPlaying !== true) {
      staleRun = 0
      continue
    }
    const offset = num(e.v.offsetUs)
    if (!Number.isFinite(offset)) continue
    current.playingSamples += 1
    if (!sawPlaying) {
      sawPlaying = true
      firstPlayingNs = num(e.atNs)
    }
    sum += offset
    if (current.playingSamples === 1) {
      current.minUs = offset
      current.maxUs = offset
    } else {
      current.minUs = Math.min(current.minUs, offset)
      current.maxUs = Math.max(current.maxUs, offset)
    }
    const abs = Math.abs(offset)
    if (abs > current.worstAbsUs) current.worstAbsUs = abs
    if (abs > toleranceUs) {
      current.overToleranceSamples += 1
      lastOverNs = num(e.atNs)
      stillOver = true
    } else {
      stillOver = false
    }
    if (e.v.pfFresh === true) {
      current.freshPlayingSamples += 1
      if (abs > current.freshWorstAbsUs) current.freshWorstAbsUs = abs
      staleRun = 0
    } else {
      current.stalePlayingSamples += 1
      staleRun += 1
      if (staleRun > current.longestStaleRun) current.longestStaleRun = staleRun
    }
  }
  close()

  const worstAbsUs = phases.reduce((w, p) => Math.max(w, p.worstAbsUs), 0)
  const freshWorstAbsUs = phases.reduce((w, p) => Math.max(w, p.freshWorstAbsUs), 0)
  const overToleranceSamples = phases.reduce((n, p) => n + p.overToleranceSamples, 0)
  return {
    toleranceUs,
    phases,
    worstAbsUs,
    freshWorstAbsUs,
    overToleranceSamples,
    pass: overToleranceSamples === 0,
  }
}
