import { VideoExportCancelled } from '@pictor-sdk/video-core'

/**
 * One export at a time, settled exactly once, cancellable anywhere.
 *
 * The experimental exporter blocked the bridge for a whole encode and threw
 * from `cancel()`. That was honest — a silent no-op behind a cancel button is
 * worse than a refusal — but it is not something a host can ship, so this is the
 * orchestration that makes cancellation real.
 *
 * ## Why cancellation cannot just reject the promise
 *
 * A Transformer nobody is listening to still encodes, still writes and still
 * holds its codecs. Rejecting in JavaScript would hand the host a cancelled
 * state over an export that is still running, still filling the cache and still
 * about to produce a file nobody is waiting for. So `cancel` reaches native
 * first and the promise settles from the job's own checkpoints.
 *
 * ## Checkpoints
 *
 * Cancellation is cooperative. The work is a sequence of stages, each of which
 * calls {@link ExportJob.checkpoint} on the way past, and the first checkpoint
 * after a cancel throws. That is why the stages are named: a cancellation
 * carries where it stopped, which is the difference between a log that says
 * "cancelled" and one that says which resources were live at the time.
 *
 * ## Settling once
 *
 * Every path — success, failure, cancellation — clears the active job, and
 * nothing may be delivered afterwards. A progress callback that arrives after a
 * host has shown a result is a UI that goes backwards from "done".
 *
 * @experimental
 */

/** The lifecycle points an export can be stopped at. @experimental */
export const EXPORT_STAGES = [
  'resolving',
  'overlays',
  'shards',
  'cadence',
  'audio',
  'concatenating',
  'finalising',
  'publishing',
] as const

/** @experimental */
export type ExportStage = (typeof EXPORT_STAGES)[number]

/** @experimental */
export interface ExportJob {
  readonly id: string
  /**
   * Give cancellation a chance to take effect.
   *
   * Throws {@link VideoExportCancelled} if the job has been cancelled. Called
   * between stages and inside long loops, because a cancel that can only be
   * observed when the work finishes is not a cancel.
   */
  checkpoint(stage: ExportStage): void
  /** Deliver progress, unless the job has settled. */
  progress(value: number, deliver: (value: number) => void): void
}

/** @experimental */
export interface ExportJobsOptions {
  /**
   * Stop the native side of a job.
   *
   * Given the job id so a late cancel cannot stop a *different* export that
   * started in the meantime.
   */
  cancelNative(jobId: string): void
  /** Injected in tests. */
  now?: () => number
}

/**
 * The job domain's ledger.
 *
 * Kept apart from the native run counters on purpose. One export job drives
 * several Transformer runs, so adding a job total to a run total produces a
 * number that reconciles with nothing — and reads like a reconciliation, which
 * is worse than reporting neither.
 *
 * @experimental
 */
export interface ExportJobCounts {
  /** Jobs that began. Refused starts are not accepted jobs. */
  accepted: number
  succeeded: number
  cancelled: number
  failed: number
  /** Exactly 0 or 1: one job at a time. */
  active: number
}

/** @experimental */
export interface ExportJobs {
  /** The running job's id, or `null`. */
  readonly active: string | null
  /**
   * `accepted === succeeded + cancelled + failed + active`, always.
   *
   * Terminal outcomes are mutually exclusive: a cancelled job is not also a
   * failed one, however it unwound.
   */
  readonly counts: ExportJobCounts
  /** Run `body` as the one active job. */
  run<T>(body: (job: ExportJob) => Promise<T>): Promise<T>
  /** Ask the running job to stop. Idempotent; a no-op when none is running. */
  cancel(): void
}

let counter = 0

/** @experimental */
export function createExportJobs(options: ExportJobsOptions): ExportJobs {
  const now = options.now ?? (() => Date.now())
  let active: string | null = null
  let cancelledAt: ExportStage | null = null
  let cancelRequested = false
  let settled = false
  let accepted = 0
  let succeeded = 0
  let cancelled = 0
  let failed = 0

  const clear = () => {
    active = null
    cancelRequested = false
    cancelledAt = null
    settled = true
  }

  return {
    get active() {
      return active
    },

    get counts() {
      return {
        accepted,
        succeeded,
        cancelled,
        failed,
        active: active === null ? 0 : 1,
      }
    },

    async run<T>(body: (job: ExportJob) => Promise<T>): Promise<T> {
      if (active !== null) {
        /*
          Refused, not queued.

          The native module runs one export per process. Interleaving two would
          have them share a Transformer, a muxer and a cache directory, and the
          first symptom would be a corrupt file rather than an error.
        */
        throw new Error(
          `createMedia3VideoExporter: an export is already running (${active}); ` +
            'cancel it before starting another',
        )
      }

      counter += 1
      accepted += 1
      const id = `export_${now().toString(36)}_${counter.toString(36)}`
      active = id
      cancelRequested = false
      cancelledAt = null
      settled = false

      const job: ExportJob = {
        id,
        checkpoint(stage) {
          if (cancelRequested) {
            cancelledAt = stage
            throw new VideoExportCancelled(id, stage)
          }
        },
        progress(value, deliver) {
          if (settled || cancelRequested) return
          deliver(value)
        },
      }

      try {
        const result = await body(job)
        /*
          A cancel that arrived while the last stage was finishing still wins.

          The alternative is resolving with a file the user asked us not to
          make, which is the outcome a cancel button exists to prevent.
        */
        if (cancelRequested) {
          throw new VideoExportCancelled(id, cancelledAt ?? 'finalising')
        }
        clear()
        succeeded += 1
        return result
      } catch (error) {
        const wasCancelled = cancelRequested
        const stage = cancelledAt ?? 'finalising'
        clear()
        if (wasCancelled) cancelled += 1
        else failed += 1
        if (wasCancelled) {
          /*
            The cancellation is the outcome, whatever the body threw.

            Tearing down a Transformer mid-encode raises its own errors, and
            reporting one of those would tell a host the export failed when the
            user had simply stopped it.
          */
          if (error instanceof VideoExportCancelled) throw error
          throw new VideoExportCancelled(id, stage)
        }
        throw error
      }
    },

    cancel() {
      // No job, nothing to stop, nothing to say. Repeated presses reach native
      // once, because a second stop for the same job is not a second request.
      if (active === null || cancelRequested) return
      cancelRequested = true
      options.cancelNative(active)
    },
  }
}
