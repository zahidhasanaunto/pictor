/**
 * Per-tick synchronisation forensics.
 *
 * A single offset number cannot say *why* video is late, and optimising against
 * it invites exactly the wrong fixes — presenting future frames, nudging the
 * clock, delaying audio. Each of those improves the number and worsens the
 * playback.
 *
 * So every tick is decomposed into causes that can be acted on separately:
 *
 * - **Frame quantisation** — video only changes every frame period, so the
 *   picture is always somewhat behind the audio instant. Bounded by one frame
 *   by definition, and not a defect.
 * - **Decoder lateness** — the frame that *should* be showing had not been
 *   decoded yet. Fix by adjusting the bounded lead or queue depth.
 * - **Scheduler lateness** — the right frame *was* available and was not
 *   selected. Fix the missed tick or the contention causing it.
 * - **Clock correction** — how far each raw `AudioTrack` report moves the
 *   extrapolated position. Large jumps mean stale timestamps or a bad baseline.
 *
 * Pure, so the decomposition is tested rather than trusted.
 *
 * @experimental
 */

export interface TickSample {
  /** Authoritative extrapolated audio time. */
  audioUs: number
  /** Age of the newest raw `getTimestamp()` report at this tick. */
  rawAgeUs: number
  /** How far the newest raw report moved the extrapolated position. */
  correctionUs: number
  /** Newest decoded frame at or before `audioUs`, or null if none is eligible. */
  newestEligiblePtsUs: number | null
  /** What was actually presented, or null. */
  presentedPtsUs: number | null
  /** Interval since the previous tick. */
  tickIntervalUs: number
  queueDepth: number
  decoderLeadUs: number
}

export interface SyncTrace {
  readonly frameUs: number
  quantisation: number[]
  decoderLate: number[]
  schedulerLate: number[]
  correction: number[]
  presentedOffset: number[]
  tickInterval: number[]
  ticks: number
  decoderLateTicks: number
  schedulerLateTicks: number
}

const MAX_SAMPLES = 20_000

export function createSyncTrace(fps: number): SyncTrace {
  const rate = Number.isFinite(fps) && fps > 0 ? fps : 30
  return {
    frameUs: Math.round(1_000_000 / rate),
    quantisation: [],
    decoderLate: [],
    schedulerLate: [],
    correction: [],
    presentedOffset: [],
    tickInterval: [],
    ticks: 0,
    decoderLateTicks: 0,
    schedulerLateTicks: 0,
  }
}

/**
 * The frame that ought to be on screen at `audioUs`.
 *
 * Assumes a regular frame grid anchored at zero, which the controlled fixture
 * has. On a variable-rate source this is an approximation and the quantisation
 * figure should be read as indicative — which is why it is stated here rather
 * than left for a reader to infer from a clean-looking number.
 */
export function expectedPtsAt(audioUs: number, frameUs: number): number {
  if (audioUs <= 0 || frameUs <= 0) return 0
  return Math.floor(audioUs / frameUs) * frameUs
}

export function record(trace: SyncTrace, sample: TickSample): SyncTrace {
  if (trace.ticks >= MAX_SAMPLES) return { ...trace, ticks: trace.ticks + 1 }

  const expected = expectedPtsAt(sample.audioUs, trace.frameUs)
  const next: SyncTrace = {
    ...trace,
    ticks: trace.ticks + 1,
    quantisation: [...trace.quantisation, sample.audioUs - expected],
    correction: [...trace.correction, Math.abs(sample.correctionUs)],
    tickInterval: [...trace.tickInterval, sample.tickIntervalUs],
    decoderLate: trace.decoderLate,
    schedulerLate: trace.schedulerLate,
    presentedOffset: trace.presentedOffset,
    decoderLateTicks: trace.decoderLateTicks,
    schedulerLateTicks: trace.schedulerLateTicks,
  }

  // Decoder lateness: the frame that should be showing was not available.
  // Measured as how far short of `expected` the newest eligible frame fell.
  const eligible = sample.newestEligiblePtsUs
  if (eligible === null || eligible < expected) {
    const shortfall = eligible === null ? sample.audioUs : expected - eligible
    next.decoderLate = [...trace.decoderLate, shortfall]
    next.decoderLateTicks = trace.decoderLateTicks + 1
  }

  // Scheduler lateness: an eligible frame existed and something older — or
  // nothing — was shown instead. This is the category that means a tick was
  // missed rather than a frame being absent.
  if (eligible !== null && (sample.presentedPtsUs === null || sample.presentedPtsUs < eligible)) {
    const behind = eligible - (sample.presentedPtsUs ?? 0)
    next.schedulerLate = [...trace.schedulerLate, behind]
    next.schedulerLateTicks = trace.schedulerLateTicks + 1
  }

  if (sample.presentedPtsUs !== null) {
    next.presentedOffset = [...trace.presentedOffset, sample.presentedPtsUs - sample.audioUs]
  }
  return next
}

export interface Distribution {
  n: number
  p50: number
  p95: number
  p99: number
  max: number
}

export function distribution(values: readonly number[]): Distribution {
  if (values.length === 0) return { n: 0, p50: 0, p95: 0, p99: 0, max: 0 }
  const abs = values.map(Math.abs).sort((a, b) => a - b)
  const at = (q: number) => abs[Math.min(abs.length - 1, Math.floor(q * abs.length))]!
  return { n: abs.length, p50: at(0.5), p95: at(0.95), p99: at(0.99), max: abs[abs.length - 1]! }
}

export interface SyncReport {
  quantisation: Distribution
  decoderLate: Distribution
  schedulerLate: Distribution
  correction: Distribution
  presentedOffset: Distribution
  tickInterval: Distribution
  ticks: number
  decoderLateTicks: number
  schedulerLateTicks: number
  frameUs: number
  /** Which cause dominates, so the fix is chosen by evidence. */
  dominant: 'none' | 'decoder' | 'scheduler' | 'quantisation'
}

export function syncReport(trace: SyncTrace): SyncReport {
  const decoderLate = distribution(trace.decoderLate)
  const schedulerLate = distribution(trace.schedulerLate)
  const quantisation = distribution(trace.quantisation)
  const presentedOffset = distribution(trace.presentedOffset)

  // Attribute by how often each fires and how badly, not by which p95 is
  // numerically larger: a rare huge decoder stall and a constant one-frame
  // scheduler lag need different fixes.
  const decoderShare = trace.ticks === 0 ? 0 : trace.decoderLateTicks / trace.ticks
  const schedulerShare = trace.ticks === 0 ? 0 : trace.schedulerLateTicks / trace.ticks
  let dominant: SyncReport['dominant'] = 'none'
  if (presentedOffset.p95 > trace.frameUs) {
    if (decoderShare >= schedulerShare && decoderShare > 0.01) dominant = 'decoder'
    else if (schedulerShare > 0.01) dominant = 'scheduler'
    else dominant = 'quantisation'
  }

  return {
    quantisation,
    decoderLate,
    schedulerLate,
    correction: distribution(trace.correction),
    presentedOffset,
    tickInterval: distribution(trace.tickInterval),
    ticks: trace.ticks,
    decoderLateTicks: trace.decoderLateTicks,
    schedulerLateTicks: trace.schedulerLateTicks,
    frameUs: trace.frameUs,
    dominant,
  }
}
