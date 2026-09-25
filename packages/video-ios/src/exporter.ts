import {
  VideoExportCancelled,
  VideoExportFailed,
  VideoExportStalled,
  type ExportSourceContext,
  type MediaSource,
  type Micros,
  type VideoExporter,
  type VideoExportProgress,
  type VideoExportResult,
  type VideoExportSpec,
  type VideoProject,
} from '@pictor-sdk/video-core'
import { nativeVideoIos } from './native'
import { backgroundHexOf, clipsFromProject } from './projectClips'

/**
 * Why an export will not start.
 *
 * Mirrors `@pictor-sdk/video-android`'s class of the same name, and for the same
 * reason the contracts give {@link VideoExportFailed} its own type: "this
 * project cannot be encoded" sends a caller to change the project, while "the
 * encode failed" sends them to retry or report a bug. A judgement made before
 * any work has started, so nothing needs cleaning up when it is thrown.
 *
 * @experimental
 */
export class VideoExportRejected extends Error {
  readonly reasons: readonly string[]
  constructor(reasons: readonly string[]) {
    super(`export rejected: ${reasons.join('; ')}`)
    this.name = 'VideoExportRejected'
    this.reasons = reasons
  }
}

/** Everything the host must supply. @experimental */
export interface IosExporterOptions {
  /**
   * Turn an opaque `MediaSource` into a path or URL AVFoundation can open.
   *
   * Never inspected here: `MediaSource` is `JsonValue` and only the host knows
   * whether it is an asset id, a `ph://` identifier or a row in a database.
   * Returning `null` fails the export naming the clip, rather than quietly
   * exporting a shorter film.
   */
  resolveSource(source: MediaSource, context: ExportSourceContext): string | null
  /**
   * How often native progress is read, and progress delivered.
   *
   * Defaults to 125 ms — 8 Hz, inside the 5–10 Hz a person can actually read.
   */
  progressPollMs?: number
  /**
   * How long with no sign of life counts as wedged.
   *
   * "No sign of life" is both counters at once: `AVAssetExportSession.progress`
   * **and** the output file's size. Progress alone is not enough — it can sit
   * still through a legitimately slow segment — and a file that is still
   * growing is proof the encoder is alive. Defaults to 30 s.
   */
  stallGraceMs?: number
}

const DEFAULT_POLL_MS = 125
const DEFAULT_STALL_GRACE_MS = 30_000

interface NativeStatus {
  state: 'waiting' | 'exporting' | 'completed' | 'failed' | 'cancelled' | 'unknown'
  progress: number
  error: string
  path: string
  bytes: number
}

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))

/**
 * Encode a project with AVFoundation.
 *
 * The composition is built by {@link clipsFromProject} — the same function the
 * preview builds from — and handed to `AVAssetExportSession` together with the
 * video composition the preview is playing. So the exported picture is not a
 * second interpretation of the project that happens to agree; it is the same
 * one.
 *
 * @experimental
 */
export function createIosVideoExporter(
  options: IosExporterOptions,
): VideoExporter {
  const pollMs = options.progressPollMs ?? DEFAULT_POLL_MS
  const graceMs = options.stallGraceMs ?? DEFAULT_STALL_GRACE_MS

  /*
    One export at a time, and what `cancel()` reaches.

    The reachable case is a cancel arriving *between polls*, while the pump is
    sleeping — that is what the flag is read for. The check before the encode
    starts is for the front half ever gaining an await (resolving sources
    asynchronously is the obvious one): today it cannot be hit, because
    `openComposition` and `startExport` are blocking-synchronous and nothing
    yields before them.
  */
  let current: { exportId: string | null; cancelled: boolean } | null = null

  return {
    async export(
      project: VideoProject,
      spec: VideoExportSpec,
      onProgress?: (progress: VideoExportProgress) => void,
    ): Promise<VideoExportResult> {
      const native = nativeVideoIos()
      if (!native) {
        throw new VideoExportRejected([
          'the PictorVideoIos native module is not installed in this app',
        ])
      }

      const job = { exportId: null as string | null, cancelled: false }
      current = job
      const jobId = `ios-export-${Date.now().toString(36)}`

      const { clips, problems } = clipsFromProject(project, options.resolveSource)
      if (problems.length > 0) throw new VideoExportRejected(problems)
      if (clips.length === 0) {
        throw new VideoExportRejected(['the project has no playable clips'])
      }

      const destination = spec.destination ?? { kind: 'temporary' as const }
      if (destination.kind === 'file' && !destination.uri.startsWith('file:')) {
        throw new VideoExportRejected([
          `destination ${destination.uri} is not a file: uri`,
        ])
      }

      const opened = JSON.parse(
        native.openComposition(JSON.stringify(clips), backgroundHexOf(project)),
      ) as { ok: boolean; error?: string; handle?: string; durationUs?: number }
      if (!opened.ok || !opened.handle) {
        throw new VideoExportFailed(
          jobId,
          'composition',
          opened.error ?? 'the composition could not be built',
        )
      }
      const handle = opened.handle
      const durationUs = (opened.durationUs ?? 0) as Micros

      try {
        if (job.cancelled) throw new VideoExportCancelled(jobId, 'composition')

        const started = JSON.parse(
          native.startExport(
            handle,
            JSON.stringify({
              path:
                destination.kind === 'file'
                  ? decodeURI(destination.uri.replace(/^file:\/\//, ''))
                  : '',
              overwrite:
                destination.kind === 'file' && destination.overwrite === true,
              // `scale` multiplies the project's own size, which is already
              // what the composition renders at.
              scale: spec.scale ?? 1,
              fps: spec.fps ?? 0,
            }),
          ),
        ) as { ok: boolean; error?: string; exportId?: string; path?: string }
        if (!started.ok || !started.exportId) {
          throw new VideoExportFailed(
            jobId,
            'start',
            started.error ?? 'the export session could not be created',
          )
        }
        job.exportId = started.exportId

        const status = await pump(native, job, jobId, durationUs, {
          pollMs,
          graceMs,
          onProgress,
        })

        /*
          Who owns the file, expressed as when the export is forgotten.

          A file destination is the caller's the moment it exists, so the export
          is disposed keeping its output and native holds nothing. A temporary
          stays registered until {@link VideoExportTemporaryResult.release},
          which disposes it *without* keeping the output — so the only thing
          that can ever delete it is this export's own release, and there is no
          general "remove a path" call on the native module for a typo to reach.
        */
        const exportId = started.exportId
        job.exportId = null
        const uri = `file://${status.path}`
        if (destination.kind === 'file') {
          native.disposeExport(exportId, true)
          return { kind: 'file', uri }
        }
        return {
          kind: 'temporary',
          uri,
          async release() {
            // Idempotent: disposing an export that is already forgotten is a
            // no-op, so releasing twice is not an error.
            native.disposeExport(exportId, false)
          },
        }
      } finally {
        if (job.exportId) native.disposeExport(job.exportId, false)
        native.close(handle)
        if (current === job) current = null
      }
    },

    cancel() {
      const job = current
      if (!job || job.cancelled) return
      /*
        The flag first, the native stop second.

        Both, not either: the flag is what ends the pump's wait and rejects the
        promise exactly once, and `cancelExport` is what stops the encoder
        burning the phone's battery on a file nobody will read. A cancel that
        only did the second would leave the pump polling a session that reports
        `cancelled` — which works, but a poll later than it needs to be.
      */
      job.cancelled = true
      if (job.exportId) nativeVideoIos()?.cancelExport(job.exportId)
    },
  }
}

/**
 * Watch one export to its end.
 *
 * Polling rather than a completion callback because that is what gives a caller
 * something to show and something to press cancel on for the whole encode; see
 * the native module's own note.
 */
async function pump(
  native: NonNullable<ReturnType<typeof nativeVideoIos>>,
  job: { exportId: string | null; cancelled: boolean },
  jobId: string,
  durationUs: Micros,
  config: {
    pollMs: number
    graceMs: number
    onProgress?: (progress: VideoExportProgress) => void
  },
): Promise<NativeStatus> {
  let lastMovement = Date.now()
  let seenProgress = -1
  let seenBytes = -1
  let stage = 'waiting'

  for (;;) {
    const exportId = job.exportId
    if (!exportId) throw new VideoExportCancelled(jobId, stage)
    const status = JSON.parse(native.exportStatus(exportId)) as NativeStatus
    stage = status.state

    if (status.state === 'completed') {
      config.onProgress?.({ progress: 1, time: durationUs })
      return status
    }
    if (status.state === 'cancelled') throw new VideoExportCancelled(jobId, stage)
    if (status.state === 'failed') {
      throw new VideoExportFailed(jobId, stage, status.error || 'no reason given')
    }
    if (status.state === 'unknown') {
      throw new VideoExportFailed(jobId, stage, 'the export session disappeared')
    }

    if (job.cancelled) {
      native.cancelExport(exportId)
      throw new VideoExportCancelled(jobId, stage)
    }

    /*
      Either counter moving is proof of life.

      Progress alone sits still through a legitimately slow segment, and a
      grace period long enough to tolerate that is too long to notice a real
      wedge. The output file's size moves independently of it, so the two
      together distinguish "slow" from "dead" without either one having to be
      generous.
    */
    if (status.progress !== seenProgress || status.bytes !== seenBytes) {
      seenProgress = status.progress
      seenBytes = status.bytes
      lastMovement = Date.now()
    } else if (Date.now() - lastMovement >= config.graceMs) {
      native.cancelExport(exportId)
      throw new VideoExportStalled(jobId, stage, Date.now() - lastMovement)
    }

    config.onProgress?.({
      progress: status.progress,
      time: Math.round(status.progress * durationUs) as Micros,
    })
    await sleep(config.pollMs)
  }
}
