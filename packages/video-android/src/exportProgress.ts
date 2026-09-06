import type { VideoExportProgress } from '@pictor/video-core'
import type { ExportStage } from './exportJob'

/**
 * How far an export has got, and how to tell slow from stuck.
 *
 * ## Weighting is derived, not decided
 *
 * Equal percentages per stage would be a lie the bar tells: a 0.1× shard writes
 * three hundred frames while its neighbour writes sixty, and splitting them
 * evenly makes the first appear stuck and the second appear instant. The weights
 * come from the work the compiler already planned — output frames per shard,
 * audio samples, the mux — so the bar moves at the rate the encoder does.
 *
 * Output frames, specifically. Cadence changes how many frames a shard *writes*
 * for a given source, and writing is what the progress is measuring the passage
 * of; counting source frames would make slow motion look fast and fast motion
 * look stuck.
 *
 * ## What 1 means
 *
 * One is not "the encoder finished". It is "the destination is complete and
 * readable", which is a later moment: there is still a mux, and after that a
 * publication. Reporting 1 at the end of encoding produces a "done" that cannot
 * yet be opened, which is worse than a bar that sits at 97 for a moment.
 *
 * ## Slow is not stuck
 *
 * The watchdog exists because progress instrumentation is the first thing in
 * this pipeline that can tell the difference. It keys on *any* advance rather
 * than on elapsed wall-clock per stage, because a 0.1× export legitimately
 * spends minutes in one shard while emitting steadily — and an export that
 * emits nothing for the threshold is wedged whatever stage it claims to be in.
 *
 * @experimental
 */

/** What a shard will write. @experimental */
export interface ShardPlan {
  /** Output frames, after cadence. */
  frames: number
}

/** @experimental */
export interface ProgressPlanInput {
  shards: readonly ShardPlan[]
  /** Mixed audio samples the timeline will produce. Zero when silent. */
  audioSamples: number
  durationUs: number
}

/** Fractions of the whole export, summing to 1. @experimental */
export interface ProgressPlan {
  shardWeights: number[]
  audioWeight: number
  /** Concatenation and mux: real work, and the last thing before publication. */
  muxWeight: number
  /**
   * Publication: writing the destination and making it readable.
   *
   * Held back deliberately so the encoded-and-muxed state cannot reach 1. A bar
   * that fills before the file exists produces a "done" that cannot be opened,
   * which is a worse lie than sitting at 97 for a moment.
   */
  publishWeight: number
  durationUs: number
  /** The totals the fractions are measured against. */
  shardFrames: number[]
  audioSamples: number
}

/**
 * How long without any advance counts as wedged.
 *
 * Measured rather than chosen: an artificially starved pipeline took 10.5 s for
 * Media3's own muxer timeout to notice, and the slowest legitimate gap observed
 * between advances at 0.1× was under a second. Twelve seconds sits past the
 * former without being reachable by the latter.
 *
 * @experimental
 */
export const STALL_GRACE_MS = 12_000

/** A unit of work, in the same currency as the weights. */
const AUDIO_UNIT = 1 / 512
const MUX_UNITS = 24
const PUBLISH_UNITS = 8

/** @experimental */
export function planProgressWeights(input: ProgressPlanInput): ProgressPlan {
  const shardUnits = input.shards.map((s) => Math.max(0, s.frames))
  const audioUnits = input.audioSamples > 0 ? input.audioSamples * AUDIO_UNIT : 0
  const total =
    shardUnits.reduce((a, b) => a + b, 0) + audioUnits + MUX_UNITS + PUBLISH_UNITS
  // The fixed mux and publish units keep this above zero, so an empty timeline
  // weighs its publication rather than dividing by nothing.
  return {
    shardWeights: shardUnits.map((u) => u / total),
    audioWeight: audioUnits / total,
    muxWeight: MUX_UNITS / total,
    publishWeight: PUBLISH_UNITS / total,
    durationUs: Math.max(0, input.durationUs),
    shardFrames: shardUnits,
    audioSamples: Math.max(0, input.audioSamples),
  }
}

/** @experimental */
export interface ProgressReporterOptions {
  plan: ProgressPlan
  durationUs: number
  onProgress?: (progress: VideoExportProgress) => void
  /** Bridge crossings are bounded to roughly this spacing. */
  throttleMs?: number
  now?: () => number
}

/** @experimental */
export interface ProgressReporter {
  /** Emit 0, once, when work begins. */
  begin(): void
  /** Report a shard's completed output frames. */
  shard(index: number, framesDone: number): void
  /** Report mixed audio samples. */
  audio(samplesDone: number): void
  /** Concatenation and mux finished. Not 1. */
  muxed(): void
  /** The destination is complete and readable. Emits 1, once. */
  complete(): void
  /** Deliver nothing further. */
  stop(): void
}

/** @experimental */
export function createProgressReporter(options: ProgressReporterOptions): ProgressReporter {
  const now = options.now ?? (() => Date.now())
  const throttleMs = options.throttleMs ?? 120
  const plan = options.plan
  const shardDone = plan.shardWeights.map(() => 0)
  let audioDone = 0
  let muxDone = 0
  let publishDone = 0
  let highest = 0
  let began = false
  let finished = false
  let stopped = false
  let lastEmitMs = Number.NEGATIVE_INFINITY

  const fraction = () => {
    let sum = 0
    for (let i = 0; i < shardDone.length; i += 1) {
      sum += plan.shardWeights[i]! * shardDone[i]!
    }
    return sum + plan.audioWeight * audioDone + plan.muxWeight * muxDone + plan.publishWeight * publishDone
  }

  const emit = (value: number, force: boolean) => {
    if (stopped) return
    /*
      Monotonic by construction.

      A native counter that restarts — a retried shard, a stage re-entered —
      must not drag the bar backwards, so what is reported is the high-water
      mark rather than the latest computation.
    */
    const next = Math.max(highest, Math.min(1, value))
    const at = now()
    if (!force && at - lastEmitMs < throttleMs) return
    highest = next
    lastEmitMs = at
    /*
      A host's callback is not allowed to end the export.

      It runs on the caller's side and can throw for reasons that have nothing
      to do with encoding — a render error, a disposed component. Aborting a
      working encode because a progress indicator failed would be the wrong
      trade in every case.
    */
    try {
      options.onProgress?.({
        progress: highest,
        time: Math.min(plan.durationUs, Math.round(plan.durationUs * highest)),
      })
    } catch {
      // Deliberately swallowed; see above.
    }
  }

  return {
    begin() {
      if (began || stopped) return
      began = true
      emit(0, true)
    },
    shard(index, framesDone) {
      if (finished || stopped) return
      if (index < 0 || index >= shardDone.length) return
      const total = Math.max(1, plan.shardFrames[index] ?? 1)
      shardDone[index] = Math.max(shardDone[index]!, Math.min(1, framesDone / total))
      emit(fraction(), false)
    },
    audio(samplesDone) {
      if (finished || stopped) return
      const total = Math.max(1, plan.audioSamples)
      audioDone = Math.max(audioDone, Math.min(1, samplesDone / total))
      emit(fraction(), false)
    },
    muxed() {
      if (finished || stopped) return
      muxDone = 1
      emit(fraction(), true)
    },
    complete() {
      if (finished || stopped) return
      finished = true
      publishDone = 1
      emit(1, true)
    },
    stop() {
      stopped = true
    },
  }
}

/** What a wedged export looked like when it was noticed. @experimental */
export interface StallVerdict {
  stage: ExportStage | string
  units: number
  idleMs: number
}

/** @experimental */
export interface StallWatchdogOptions {
  thresholdMs?: number
}

/** @experimental */
export interface StallWatchdog {
  /** Record that a stage reported. Any report counts, moved or not. */
  advanced(stage: ExportStage | string, units: number, atMs: number): void
  /** The verdict if nothing has reported for the threshold, else `null`. */
  stalledFor(atMs: number): StallVerdict | null
}

/**
 * Slow is not stuck.
 *
 * Keyed on *any* report rather than on elapsed time per stage: a 0.1× export
 * spends minutes inside one shard and is perfectly healthy while doing it, and
 * a stage timeout would either fire on that or be too long to catch anything.
 * What distinguishes a wedge is silence.
 *
 * Fires once. A wedged export is one event, and the cleanup it triggers is the
 * same path cancellation already proved.
 *
 * @experimental
 */
export function createStallWatchdog(options: StallWatchdogOptions = {}): StallWatchdog {
  const thresholdMs = options.thresholdMs ?? STALL_GRACE_MS
  let lastStage: ExportStage | string | null = null
  let lastUnits = 0
  let lastAtMs = 0
  let fired = false

  return {
    advanced(stage, units, atMs) {
      lastStage = stage
      lastUnits = units
      lastAtMs = atMs
    },
    stalledFor(atMs) {
      // Nothing has started, so nothing is stalled.
      if (fired || lastStage === null) return null
      const idleMs = atMs - lastAtMs
      if (idleMs < thresholdMs) return null
      fired = true
      return { stage: lastStage, units: lastUnits, idleMs }
    },
  }
}
