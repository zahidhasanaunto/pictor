import { requireNative } from './player'

/**
 * The paired player trace.
 *
 * Both players sampled on one monotonic clock, buffered natively and drained
 * afterwards. It exists because the question — do the picture and the sound
 * agree — needs samples closer together than a bridge hop, and far closer than
 * `uiautomator` can time.
 *
 * Diagnostics-only in native: a build without them refuses, and even with them
 * it does nothing until armed.
 *
 * @experimental
 */

/** One sample or event. @experimental */
export interface TraceEvent {
  seq: number
  /** `System.nanoTime()`, the clock both players publish on. */
  atNs: number
  type: string
  v: Record<string, unknown>
}

/** @experimental */
export interface TracePage {
  ok: boolean
  events: TraceEvent[]
  nextSeq: number
  total: number
  /** Events overwritten before they could be read. Non-zero means a hole. */
  dropped: number
}

const EMPTY: TracePage = { ok: false, events: [], nextSeq: 0, total: 0, dropped: 0 }

/** Arm the trace and start sampling. @experimental */
export function armPreviewTrace(on: boolean, intervalMs = 25): boolean {
  try {
    const value = JSON.parse(requireNative().previewTraceArm(on, intervalMs)) as { ok?: boolean }
    return value.ok === true
  } catch {
    return false
  }
}

/** Label the trace, so a harness can find its own cases. @experimental */
export function markPreviewTrace(label: string): void {
  try {
    requireNative().previewTraceMark(label)
  } catch {
    // Unarmed or unavailable; a mark that lands nowhere is not worth raising.
  }
}

/**
 * Drain a page of events.
 *
 * Paged rather than whole: a full trace is far past what a single log line
 * survives, and truncation in the middle is the failure this is meant to
 * detect rather than cause.
 *
 * @experimental
 */
export function drainPreviewTrace(fromSeq: number, limit = 200): TracePage {
  try {
    const value = JSON.parse(requireNative().previewTraceDrain(fromSeq, limit)) as TracePage
    return value.ok ? value : EMPTY
  } catch {
    return EMPTY
  }
}

/**
 * Every event, drained in pages until the buffer is exhausted.
 *
 * @experimental
 */
export function drainAllPreviewTrace(limit = 200): TracePage {
  const events: TraceEvent[] = []
  let seq = 0
  let dropped = 0
  let total = 0
  // Bounded: the ring is finite, so this cannot page forever even if the
  // sampler is still running while it drains.
  for (let guard = 0; guard < 200; guard += 1) {
    const page = drainPreviewTrace(seq, limit)
    if (!page.ok || page.events.length === 0) {
      total = page.total || total
      break
    }
    events.push(...page.events)
    dropped += page.dropped
    total = page.total
    if (page.nextSeq === seq) break
    seq = page.nextSeq
  }
  return { ok: true, events, nextSeq: seq, total, dropped }
}

/**
 * The offset between the players, summarised over the samples that mattered.
 *
 * Only samples where **both** players were playing are counted: a paused
 * player's position does not advance, so including it would average in a
 * divergence that is not drift.
 *
 * @experimental
 */
export function summariseOffsets(events: readonly TraceEvent[]): {
  samples: number
  playingSamples: number
  minUs: number
  maxUs: number
  meanUs: number
  worstAbsUs: number
} {
  let n = 0
  let min = Number.POSITIVE_INFINITY
  let max = Number.NEGATIVE_INFINITY
  let sum = 0
  let samples = 0
  for (const e of events) {
    if (e.type !== 'sample') continue
    samples += 1
    if (e.v.videoPlaying !== true || e.v.audioPlaying !== true) continue
    const offset = Number(e.v.offsetUs)
    if (!Number.isFinite(offset)) continue
    n += 1
    sum += offset
    if (offset < min) min = offset
    if (offset > max) max = offset
  }
  return {
    samples,
    playingSamples: n,
    minUs: n > 0 ? min : 0,
    maxUs: n > 0 ? max : 0,
    meanUs: n > 0 ? Math.round(sum / n) : 0,
    worstAbsUs: n > 0 ? Math.max(Math.abs(min), Math.abs(max)) : 0,
  }
}

/**
 * What the stall coordinator has done.
 *
 * Holds, releases and realigning seeks. A gate asserts that seams produced
 * holds and that every hold resolved — a coordinator that never engaged and one
 * that engaged and never released look identical in an offset summary.
 *
 * @experimental
 */
export function previewSyncCounters(): Record<string, unknown> {
  try {
    return JSON.parse(requireNative().previewSyncCounters()) as Record<string, unknown>
  } catch {
    return { ok: false }
  }
}

/**
 * Stop playback for a host reason — background, picker, unmount.
 *
 * Overrides a resume the coordinator is holding, so playback cannot restart at
 * a moment nobody asked for.
 *
 * @experimental
 */
export function stopPreviewForHost(reason: string): void {
  try {
    requireNative().previewSyncStop(reason)
  } catch {
    // No adapter, or nothing playing. Neither is worth raising in teardown.
  }
}

/**
 * Frames offered, queued and drawn.
 *
 * The instrument-disruption check reads this with tracing off and again with it
 * on: if the drawn count advances at the same rate either way, the trace is not
 * changing what it measures. Three defects in this area were the measurement
 * rather than the product, so that check comes before the numbers do.
 *
 * @experimental
 */
export function previewFramePipeline(): Record<string, number> {
  try {
    return JSON.parse(requireNative().previewFramePipeline()) as Record<string, number>
  } catch {
    return {}
  }
}
