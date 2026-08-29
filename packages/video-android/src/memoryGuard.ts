/**
 * A debug safety cutoff on native memory.
 *
 * **Remove before production.** This exists because an earlier revision drove
 * the native heap to 1.5 GB in sixty seconds and the process was killed —
 * taking other applications on the device with it, since Android reclaims from
 * everything before it gives up on the foreground app. A diagnostic run must
 * not be able to do that again.
 *
 * Two independent triggers, because a leak can be fast or merely relentless:
 *
 * - **Ceiling.** An absolute limit, well under anything that would put the
 *   device under pressure.
 * - **Sustained rise.** Memory that climbs across every sample of a window with
 *   no plateau, which is what a slow leak looks like and what a ceiling alone
 *   would take minutes to catch.
 *
 * Pure, so the rule is tested rather than trusted: a cutoff that misfires stops
 * a good run, and one that never fires is not a cutoff.
 *
 * @experimental
 */

export interface MemoryGuard {
  readonly ceilingBytes: number
  readonly windowSamples: number
  /** Minimum total climb across the window to count as a rise, in bytes. */
  readonly riseBytes: number
  samples: number[]
  tripped: null | 'ceiling' | 'sustained-rise'
}

/**
 * 250 MB. Healthy single-clip playback plateaus near 65 MB.
 *
 * Was 400 MB, which a 1 MB/s leak takes six minutes to reach — long enough for
 * a five-minute run to finish, look successful, and leave the process fat
 * enough that the next run pushed the device into reclaiming from other
 * applications.
 */
export const DEFAULT_CEILING_BYTES = 250 * 1024 * 1024

/** Forty samples at 4 Hz — ten seconds of uninterrupted climbing. */
export const DEFAULT_WINDOW_SAMPLES = 40

/**
 * 8 MB across the window: ~0.8 MB/s.
 *
 * Was 24 MB over three seconds — 8 MB/s, calibrated against a leak that hit
 * 1.5 GB in a minute. It was blind to the 1.07 MB/s leak that actually got the
 * process killed, so the cutoff never fired. A cutoff tuned only to the last
 * failure is not a cutoff.
 *
 * A threshold this small is safe only because the rise must also be *strictly*
 * increasing at every one of the forty samples. Real memory jitters; a leak
 * does not.
 */
export const DEFAULT_RISE_BYTES = 8 * 1024 * 1024

export function createMemoryGuard(
  ceilingBytes = DEFAULT_CEILING_BYTES,
  windowSamples = DEFAULT_WINDOW_SAMPLES,
  riseBytes = DEFAULT_RISE_BYTES,
): MemoryGuard {
  return {
    ceilingBytes,
    windowSamples: Math.max(3, Math.floor(windowSamples)),
    riseBytes,
    samples: [],
    tripped: null,
  }
}

/**
 * Record a reading and decide whether to stop.
 *
 * Once tripped it stays tripped: the caller has already torn the session down,
 * and a guard that untrips would invite it to start again into the same leak.
 */
export function observeMemory(guard: MemoryGuard, bytes: number): MemoryGuard {
  if (guard.tripped) return guard
  if (!Number.isFinite(bytes) || bytes <= 0) return guard

  if (bytes >= guard.ceilingBytes) {
    return { ...guard, samples: [...guard.samples, bytes].slice(-guard.windowSamples), tripped: 'ceiling' }
  }

  const samples = [...guard.samples, bytes].slice(-guard.windowSamples)
  if (samples.length < guard.windowSamples) return { ...guard, samples }

  // **Strictly** increasing across the whole window, and a meaningful total
  // climb. Both conditions matter, and strictness is the subtle one: allowing
  // equal consecutive samples made a single large allocation followed by a flat
  // plateau — a decoder starting up — read as a leak. A leak climbs at every
  // sample; an allocation climbs once and then stops.
  let climbing = true
  for (let i = 1; i < samples.length; i++) {
    if (samples[i]! <= samples[i - 1]!) {
      climbing = false
      break
    }
  }
  const climb = samples[samples.length - 1]! - samples[0]!
  if (climbing && climb >= guard.riseBytes) {
    return { ...guard, samples, tripped: 'sustained-rise' }
  }
  return { ...guard, samples }
}

/** A sentence a human can act on, or null while nothing is wrong. */
export function describeTrip(guard: MemoryGuard): string | null {
  if (!guard.tripped) return null
  const mb = (b: number) => (b / (1024 * 1024)).toFixed(0)
  const latest = guard.samples[guard.samples.length - 1] ?? 0
  return guard.tripped === 'ceiling'
    ? `native heap reached ${mb(latest)} MB (ceiling ${mb(guard.ceilingBytes)} MB) — session released`
    : `native heap rose ${mb(latest - (guard.samples[0] ?? 0))} MB across ${guard.samples.length} samples without plateauing — session released`
}
