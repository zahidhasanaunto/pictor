/**
 * A/V offset, separated into steady state and transients.
 *
 * A single "max drift" number is not evidence of synchronisation. Startup, a
 * seek and a resume each move the playhead discontinuously, and the offset in
 * the first frames afterwards says nothing about whether playback holds sync —
 * it says how quickly the pipeline recovers. Reporting them together produced a
 * max of 149 ms against a 33.3 ms frame and no way to tell which it was.
 *
 * So samples inside {@link SETTLE_US} of a discontinuity are counted as
 * transient and reported with a recovery time; everything else is steady state
 * and reported as p50 / p95 / max. Pure, so the classification is testable.
 *
 * @experimental
 */

/** How long after a discontinuity a sample is still considered transient. */
export const SETTLE_US = 500_000

/**
 * Consecutive in-frame samples needed to call a transient over.
 *
 * One is not enough. After a start or a seek the pipeline fills unevenly, and a
 * single sample can land inside a frame while the next twenty do not — which
 * closed the transient immediately and let the whole fill period count as
 * steady state, reporting a p50 of 49 ms for playback whose settled offset was
 * under 10 ms. Recovery has to be sustained to be recovery.
 */
export const RECOVERY_SAMPLES = 10

export interface DriftMonitor {
  /** Steady-state samples, sorted lazily on read. */
  steady: number[]
  transientMaxUs: number
  transientCount: number
  /** Longest time taken to return inside one frame after a discontinuity. */
  worstRecoveryUs: number
  /** Playhead time of the last discontinuity, or null when none is pending. */
  pendingSince: number | null
  /** Consecutive in-frame samples seen since the discontinuity. */
  recovering: number
  frameUs: number
}

export function createDriftMonitor(fps: number): DriftMonitor {
  const rate = Number.isFinite(fps) && fps > 0 ? fps : 30
  return {
    steady: [],
    transientMaxUs: 0,
    transientCount: 0,
    worstRecoveryUs: 0,
    pendingSince: null,
    recovering: 0,
    frameUs: Math.round(1_000_000 / rate),
  }
}

/** Start, seek or resume: the next samples are transient by definition. */
export function markDiscontinuity(monitor: DriftMonitor, positionUs: number): DriftMonitor {
  return { ...monitor, pendingSince: positionUs, recovering: 0 }
}

/**
 * Record one offset at `positionUs`.
 *
 * A transient ends when the offset comes back inside one frame, or when
 * {@link SETTLE_US} has elapsed — whichever is first. Recovery is measured to
 * the first sample that is back inside a frame, so a transient that never
 * recovers is reported as the full settle window rather than as zero.
 */
export function recordDrift(
  monitor: DriftMonitor,
  driftUs: number,
  positionUs: number,
): DriftMonitor {
  const inFrame = Math.abs(driftUs) <= monitor.frameUs

  if (monitor.pendingSince !== null) {
    const elapsed = Math.max(0, positionUs - monitor.pendingSince)
    const recovering = inFrame ? monitor.recovering + 1 : 0
    if (recovering >= RECOVERY_SAMPLES) {
      return {
        ...monitor,
        pendingSince: null,
        recovering: 0,
        worstRecoveryUs: Math.max(monitor.worstRecoveryUs, elapsed),
        transientMaxUs: Math.max(monitor.transientMaxUs, Math.abs(driftUs)),
        transientCount: monitor.transientCount + 1,
      }
    }
    if (elapsed < SETTLE_US) {
      return {
        ...monitor,
        recovering,
        transientMaxUs: Math.max(monitor.transientMaxUs, Math.abs(driftUs)),
        transientCount: monitor.transientCount + 1,
      }
    }
    // Never came back inside a frame within the window. Stop excusing it: from
    // here the samples are steady state, and they will show as a failure.
    return {
      ...recordSteady({ ...monitor, pendingSince: null, recovering: 0 }, driftUs),
      worstRecoveryUs: Math.max(monitor.worstRecoveryUs, SETTLE_US),
    }
  }

  return recordSteady(monitor, driftUs)
}

/** Cap on retained samples, so a long run cannot grow without bound. */
const MAX_SAMPLES = 20_000

function recordSteady(monitor: DriftMonitor, driftUs: number): DriftMonitor {
  if (monitor.steady.length >= MAX_SAMPLES) return monitor
  return { ...monitor, steady: [...monitor.steady, driftUs] }
}

export interface DriftReport {
  samples: number
  p50Us: number
  p95Us: number
  maxUs: number
  withinOneFrame: boolean
  transientMaxUs: number
  transientCount: number
  worstRecoveryUs: number
  frameUs: number
}

export function driftReport(monitor: DriftMonitor): DriftReport {
  const abs = monitor.steady.map(Math.abs).sort((a, b) => a - b)
  const at = (q: number) => (abs.length === 0 ? 0 : abs[Math.min(abs.length - 1, Math.floor(q * abs.length))]!)
  const max = abs.length === 0 ? 0 : abs[abs.length - 1]!
  return {
    samples: abs.length,
    p50Us: at(0.5),
    p95Us: at(0.95),
    maxUs: max,
    // The claim being made, stated as a boolean so it cannot be read loosely.
    withinOneFrame: abs.length > 0 && max <= monitor.frameUs,
    transientMaxUs: monitor.transientMaxUs,
    transientCount: monitor.transientCount,
    worstRecoveryUs: monitor.worstRecoveryUs,
    frameUs: monitor.frameUs,
  }
}
