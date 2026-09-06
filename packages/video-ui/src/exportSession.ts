import {
  VideoExportCancelled,
  VideoExportFailed,
  VideoExportStalled,
  type VideoExportResult,
  type VideoExportSpec,
  type VideoExporter,
  type VideoProject,
} from '@pictor/video-core'

/**
 * One export, from a button press to a result somebody owns.
 *
 * ## Why this is not in the screen
 *
 * Every hard part here is an ordering, and orderings are not reachable by
 * tapping: a second press arriving while the first is still resolving, a cancel
 * landing after the encode finished but before the promise settled, a completion
 * from a job the user already retried past. Each of them has a wrong answer that
 * looks fine — a duplicate export, a leaked file, a "done" over a result that
 * belongs to nothing — so they live here, where a test can perform them.
 *
 * ## Ownership is the part that leaks
 *
 * A successful temporary export hands back a file the adapter will not delete.
 * The completion UI owns it while it is on screen, and exactly one thing has to
 * release it afterwards — dismiss, retry, unmount, or a newer result taking its
 * place. Releasing twice is harmless (the adapter refuses a path it did not
 * create); releasing zero times fills the user's cache with videos nobody asked
 * to keep.
 *
 * The awkward case is a **cancel that loses the race**. The exporter settles
 * cancelled whenever a cancel was requested, so the UI shows cancelled — but the
 * encode may already have produced a file. Nothing else will come back for it,
 * so this releases it and reports the cancellation. That is the one place where
 * a result is owned and disposed of without ever being shown.
 *
 * ## What it deliberately does not do
 *
 * No sharing, no gallery, no file destinations, no background work, no preview
 * player. It starts a temporary export, reports where it got to, and says who
 * owns the result.
 *
 * @experimental
 */

/** @experimental */
export type ExportPhase =
  | 'idle'
  | 'preparing'
  | 'exporting'
  | 'cancelling'
  | 'completed'
  | 'cancelled'
  | 'failed'

/**
 * Why an export ended badly, in the four ways a person has to tell apart.
 *
 * A single "export failed" would send every one of these to the same dead end.
 * "The project has a photo clip in it" is fixable by editing; "the device is
 * full" is fixable by deleting something; "it stopped responding" is worth
 * retrying; "you cancelled" is not a problem at all.
 *
 * @experimental
 */
export type ExportFailureKind = 'rejected' | 'stalled' | 'failed'

/** @experimental */
export interface ExportFailure {
  kind: ExportFailureKind
  /** Safe to display: no path, no stack, no native identifier. */
  message: string
  /** Present when the adapter named one. Not shown; useful in a log. */
  stage?: string
}

/** @experimental */
export interface ExportSessionState {
  phase: ExportPhase
  /**
   * 0..1, monotonic within a job, and never 1 before the result is readable.
   *
   * Capped below 1 while work is in flight even if the adapter reports 1,
   * because "100%" over a promise that has not resolved is a completion claim
   * the session cannot make yet.
   */
  progress: number
  /** Whole percent, for display. Never 100 before {@link phase} is completed. */
  percent: number
  /** The completed export, while the completion UI owns it. */
  result: VideoExportResult | null
  failure: ExportFailure | null
  /** `true` while an export is running, so a button can be disabled. */
  busy: boolean
}

/** @experimental */
export interface ExportSessionOptions {
  exporter: VideoExporter
  /**
   * Stop playback before encoding starts.
   *
   * The editor's player and the exporter both want a decoder and a surface, and
   * an export that begins while preview is running competes with it for both.
   */
  pausePlayback?: () => void
  /**
   * Reported when releasing a temporary fails.
   *
   * Deliberately not an export failure. The file was produced, the user has it,
   * and turning a finished export into a failed one because a cache delete
   * returned false would be a lie about the thing they care about.
   */
  onReleaseFailed?: (error: unknown) => void
  onChange?: (state: ExportSessionState) => void
}

/** @experimental */
export interface ExportSession {
  readonly state: ExportSessionState
  /** Begin one export to a temporary. Ignored while one is active. */
  start(project: VideoProject, spec?: VideoExportSpec): void
  /** Ask the running export to stop. Idempotent. */
  cancel(): void
  /** Discard the outcome and start again. */
  retry(project: VideoProject, spec?: VideoExportSpec): void
  /** Dismiss a finished outcome, releasing anything it owned. */
  dismiss(): void
  /** Cancel anything running and release anything held. For unmount. */
  dispose(): void
  subscribe(listener: (state: ExportSessionState) => void): () => void
}

const IDLE: ExportSessionState = {
  phase: 'idle',
  progress: 0,
  percent: 0,
  result: null,
  failure: null,
  busy: false,
}

/**
 * A message a person can act on, with nothing private in it.
 *
 * The adapter's own text is already redacted to filenames, but it is written
 * for a log. This is written for someone holding a phone, and it never carries
 * a path, a stack or a native identifier — those go to `stage`, which is not
 * displayed.
 */
function describe(error: unknown): ExportFailure {
  if (error instanceof VideoExportStalled) {
    return {
      kind: 'stalled',
      message: 'The export stopped responding. Try again.',
      stage: error.stage,
    }
  }
  if (error instanceof VideoExportFailed) {
    return {
      kind: 'failed',
      message: 'Something went wrong while exporting. Try again.',
      stage: error.stage,
    }
  }
  /*
    A rejection is the one whose detail is worth showing.

    It names a clip or a field the user can do something about — a photo clip,
    an unsupported rate — and hiding that behind "something went wrong" would
    leave them with no way forward. `VideoExportRejected` is matched by name
    rather than by class so a host that bundles its own copy of the adapter
    still gets the right message.
  */
  const named = error as { name?: string; message?: string }
  if (named?.name === 'VideoExportRejected' && typeof named.message === 'string') {
    return { kind: 'rejected', message: named.message.replace(/^export rejected:\s*/, '') }
  }
  return { kind: 'failed', message: 'Something went wrong while exporting. Try again.' }
}

/** @experimental */
export function createExportSession(options: ExportSessionOptions): ExportSession {
  let state: ExportSessionState = IDLE
  const listeners = new Set<(next: ExportSessionState) => void>()

  /*
    Which export a callback belongs to.

    Incremented on every start and on every disposal of an outcome, so a
    progress event or a settlement from a job the user has already retried past
    can be recognised and dropped. Without it a slow job A can overwrite job B's
    percentage, or replace its result.
  */
  let token = 0
  let cancelRequested = false
  let disposed = false

  const emit = (next: Partial<ExportSessionState>) => {
    state = { ...state, ...next }
    /*
      A listener is not allowed to end an export.

      Subscribers are renderers, and a renderer throws for reasons that have
      nothing to do with encoding — a disposed component, a bad interpolation.
      Letting that escape would abort the encode *and*, because the first
      emission happens before the adapter is called, sometimes prevent it from
      starting at all. The adapter isolates the host's progress callback for the
      same reason; this is the same rule one layer up.
    */
    for (const listener of [...listeners]) {
      try {
        listener(state)
      } catch {
        // Deliberately swallowed; see above.
      }
    }
    try {
      options.onChange?.(state)
    } catch {
      // Deliberately swallowed; see above.
    }
  }

  /**
   * Let go of a temporary, once, without letting the attempt matter.
   *
   * A file result is never released: the caller chose that path, and its branch
   * has no `release` to call — so this is a `kind` check rather than an optional
   * chain, which would silently do nothing if the shape ever changed.
   */
  const release = (result: VideoExportResult | null) => {
    if (result === null || result.kind !== 'temporary') return
    void Promise.resolve()
      .then(() => result.release())
      .catch((error: unknown) => {
        // Reported, never promoted: the export succeeded and the user has the
        // file. A failed cache delete does not undo that.
        options.onReleaseFailed?.(error)
      })
  }

  const begin = (project: VideoProject, spec?: VideoExportSpec) => {
    if (disposed || state.busy) return
    // Anything the previous outcome owned goes before the next one starts, so
    // two results are never held at once.
    release(state.result)
    token += 1
    const mine = token
    cancelRequested = false
    options.pausePlayback?.()
    emit({ phase: 'preparing', progress: 0, percent: 0, result: null, failure: null, busy: true })

    void options.exporter
      .export(project, { ...spec, destination: { kind: 'temporary' } }, (update) => {
        // Not merely "my job": a settled job's adapter may still be unwinding,
        // and a percentage arriving over a completed or failed screen would
        // move a bar the user has already been told is finished with.
        if (mine !== token || disposed || !state.busy) return
        /*
          Monotonic, and never 100 while the promise is unsettled.

          The adapter already emits 1 only after the destination is verified
          readable, so this cap is redundant — deliberately. The claim "100%
          means there is a file you can open" is worth holding in both places,
          because one of them is the one a person reads.
        */
        const next = Math.max(state.progress, Math.min(0.999, update.progress))
        emit({
          phase: state.phase === 'preparing' ? 'exporting' : state.phase,
          progress: next,
          percent: Math.min(99, Math.floor(next * 100)),
        })
      })
      .then((result) => {
        if (mine !== token || disposed) {
          // A result nobody is waiting for still exists on disk.
          release(result)
          return
        }
        if (cancelRequested) {
          /*
            The cancel wins, and the file it raced still has to go.

            The adapter settles cancelled whenever a cancel was requested, so
            this branch is narrow: a success that resolved before the request
            reached it. Showing "done" would contradict the button the user
            pressed; dropping the result would leave a video in the cache that
            nothing will ever come back for.
          */
          release(result)
          emit({ phase: 'cancelled', progress: 0, percent: 0, result: null, busy: false })
          return
        }
        emit({ phase: 'completed', progress: 1, percent: 100, result, failure: null, busy: false })
      })
      .catch((error: unknown) => {
        if (mine !== token || disposed) return
        if (error instanceof VideoExportCancelled || cancelRequested) {
          emit({ phase: 'cancelled', progress: 0, percent: 0, result: null, busy: false })
          return
        }
        emit({
          phase: 'failed',
          progress: 0,
          percent: 0,
          result: null,
          failure: describe(error),
          busy: false,
        })
      })
  }

  return {
    get state() {
      return state
    },

    start(project, spec) {
      begin(project, spec)
    },

    cancel() {
      // Only a running export can be cancelled, and only once: repeated presses
      // reach the adapter once, which reaches native once.
      if (!state.busy || cancelRequested) return
      cancelRequested = true
      emit({ phase: 'cancelling' })
      options.exporter.cancel()
    },

    retry(project, spec) {
      // A retry over a running export would be a second job; the button is
      // disabled while busy, and this refuses in case it is not.
      if (state.busy) return
      begin(project, spec)
    },

    dismiss() {
      if (state.busy) return
      release(state.result)
      // A new token, so a settlement still in flight from the dismissed job
      // cannot resurrect it.
      token += 1
      emit({ ...IDLE })
    },

    dispose() {
      if (disposed) return
      /*
        Unmounting is a cancellation.

        There is no foreground-service contract here, so an export that outlives
        its screen is an encode nobody can see, stop or collect the result of.
      */
      if (state.busy && !cancelRequested) {
        cancelRequested = true
        options.exporter.cancel()
      }
      release(state.result)
      disposed = true
      token += 1
      state = { ...IDLE }
      listeners.clear()
    },

    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}
