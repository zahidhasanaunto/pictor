import { type Micros } from './time'
import { type MediaMetadata, type MediaSource, type Size, type VideoProject } from './types'

/**
 * What this package needs from the outside, declared and never implemented.
 *
 * Decoding a video frame, keeping a playback clock and encoding a file all
 * require platform code. `@pictor-sdk/video-core` has none and must keep none — so
 * it states the shape of each capability and takes it as an argument.
 *
 * That is what lets the timeline be tested in plain Node against fakes, and
 * what keeps native code confined to separately installable adapter packages
 * that core, Skia and UI never depend on.
 *
 * @experimental
 */

// ─────────────────────────────────────────────────────────────
// Decoding
// ─────────────────────────────────────────────────────────────

/** One decoded frame, however the adapter represents it. */
export interface DecodedFrame {
  /**
   * The adapter's own handle — a texture, a bitmap, a pointer.
   *
   * Opaque here for the same reason `MediaSource` is: this package must not
   * know what a frame is made of, only when one is wanted.
   */
  image: unknown
  /** The source time actually decoded, which may differ from the request. */
  sourceTime: Micros
  size: Size
}

/**
 * Reads frames and metadata from sources.
 *
 * Implemented by an adapter package. Every method is asynchronous because every
 * real implementation is.
 */
export interface VideoDecoder {
  /** What the source is: duration, size, frame rate, whether it has audio. */
  probe(source: MediaSource): Promise<MediaMetadata>
  /**
   * The frame at a source time.
   *
   * Adapters seek to the nearest decodable frame at or before the request, and
   * report what they actually got in `sourceTime` — a caller that needs to know
   * whether it got the exact frame can compare.
   */
  frameAt(source: MediaSource, sourceTime: Micros): Promise<DecodedFrame | null>
  /** Release anything held for a source. */
  release(source: MediaSource): void
}

// ─────────────────────────────────────────────────────────────
// Playback
// ─────────────────────────────────────────────────────────────

/** Whether a clock is running, and why it is not. */
export type PlaybackState = 'idle' | 'playing' | 'paused' | 'ended'

/**
 * A clock the player drives the timeline from.
 *
 * Deliberately not `Date.now()` or a frame loop: on a device the audible clock
 * is the audio device, and video that follows a wall clock instead drifts out
 * of sync with its own sound. An adapter that plays audio implements this over
 * that clock; one that does not can implement it over anything monotonic.
 */
export interface PlaybackClock {
  /** Current position on the timeline. */
  now(): Micros
  /** Begin advancing from the current position. */
  play(): void
  pause(): void
  /** Jump to a position, playing or not. */
  seek(time: Micros): void
  readonly state: PlaybackState
  /** Notified when the position or state changes. Returns an unsubscribe. */
  subscribe(listener: () => void): () => void
}

// ─────────────────────────────────────────────────────────────
// Export
// ─────────────────────────────────────────────────────────────

/**
 * Where an export should end up.
 *
 * Omitted means {@link VideoExportTemporaryDestination}, which is what an editor
 * wants: a file to preview, share or discard, with no permission and no name
 * chosen before the user has seen the result.
 *
 * @experimental
 */
export type VideoExportDestination =
  | VideoExportTemporaryDestination
  | VideoExportFileDestination

/**
 * A unique file in the app's own cache.
 *
 * It survives a successful return — the caller has the uri and nothing sweeps
 * it out from under them — until they release it. That is the trade: the adapter
 * cannot know when a host has finished with a preview, so it does not guess.
 *
 * @experimental
 */
export interface VideoExportTemporaryDestination {
  kind: 'temporary'
}

/**
 * A path the host chose.
 *
 * `file:` only, for now. A `content:` uri is a different problem — a document
 * provider need not be a filesystem at all, so there is no rename to be atomic
 * about — and pretending otherwise would mean publishing by copy and hoping.
 *
 * @experimental
 */
export interface VideoExportFileDestination {
  kind: 'file'
  /** A `file:` uri. Anything else is refused by name. */
  uri: string
  /**
   * Replace an existing file at the target.
   *
   * `false` (the default) refuses rather than overwriting, and refuses through
   * an operation that cannot lose a race: checking whether the file exists and
   * then writing it is two steps with a gap, and something else can create the
   * target inside it.
   */
  overwrite?: boolean
}

/** What an exporter is being asked to produce. */
export interface VideoExportSpec {
  /** Multiplier on `project.size`. 1 is native. */
  scale?: number
  /** Frames per second to encode. Defaults to the project's. */
  fps?: number
  /** Container/codec hint; adapters decide what they support. */
  format?: 'mp4' | 'webm' | (string & {})
  /** Target bitrate in bits per second. */
  bitrate?: number
  /** Where the file goes. Omitted means a temporary in the app's cache. */
  destination?: VideoExportDestination
}

/** How far an export has got, for a progress indicator. */
export interface VideoExportProgress {
  /** 0..1. */
  progress: number
  /** The timeline position being encoded. */
  time: Micros
}

/**
 * An export the caller asked to stop.
 *
 * A distinct type rather than a message, because a host has to tell "the user
 * pressed cancel" from "the encode failed" and must not do it by matching a
 * string — a wording change would silently turn a cancellation into an error
 * dialog. Carries the job it belonged to and the stage it stopped at, so a log
 * can say where the work ended without the host parsing anything.
 */
export class VideoExportCancelled extends Error {
  readonly jobId: string
  /** The lifecycle point the export was at when it stopped. */
  readonly stage: string
  constructor(jobId: string, stage: string) {
    super(`export cancelled during ${stage}`)
    this.name = 'VideoExportCancelled'
    this.jobId = jobId
    this.stage = stage
  }
}

/**
 * An export that stopped reporting.
 *
 * Distinct from both cancellation and failure, because it is neither: nobody
 * asked to stop, and nothing reported an error. A wedged pipeline produces no
 * signal at all, so the only evidence is silence — and a host that cannot tell
 * silence from a slow encode either gives up on healthy work or waits forever
 * on dead work.
 *
 * Carries how long the silence lasted, so "we gave up" can be distinguished
 * from "it failed" in a log without parsing a message.
 */
export class VideoExportStalled extends Error {
  readonly jobId: string
  /** The lifecycle point the export was at when it went quiet. */
  readonly stage: string
  /** How long nothing was heard from any source. */
  readonly idleMs: number
  constructor(jobId: string, stage: string, idleMs: number) {
    super(`export stalled during ${stage}: nothing reported for ${idleMs} ms`)
    this.name = 'VideoExportStalled'
    this.jobId = jobId
    this.stage = stage
    this.idleMs = idleMs
  }
}

/**
 * Which part of the project a source belongs to.
 *
 * Passed to a host's resolver so it can answer for the right thing. Without it
 * the adapter has to hand over *some* clip as context, and the audio path did
 * exactly that: every span — project music included — was resolved with the
 * first video clip. A resolver that keys on the clip returns that clip's media
 * for the whole timeline's audio, and the result is a plausible file with the
 * wrong sound in it.
 *
 * Deliberately platform-neutral and identifier-only. The adapter receives
 * resolved uris; native code never learns what a clip or an audio item is.
 *
 * @experimental
 */
export type ExportSourceContext =
  | { kind: 'clip'; clipId: string }
  | { kind: 'audio'; audioId: string }

/**
 * What an export produced, and who is responsible for it.
 *
 * Discriminated rather than a bare uri, because the two cases have different
 * owners. A temporary belongs to the adapter until the caller says otherwise,
 * and something has to delete it. A file destination belongs to the caller, who
 * chose the path — so there is deliberately no `release` on that branch. A
 * single shape carrying an optional cleanup method would put a "delete the
 * user's video" call one typo away from every success path.
 *
 * Both branches carry `uri`, so a caller that only reads that keeps working.
 *
 * @experimental
 */
export type VideoExportResult =
  | VideoExportTemporaryResult
  | VideoExportFileResult

/** @experimental */
export interface VideoExportTemporaryResult {
  kind: 'temporary'
  /** A file in the adapter's cache. Valid until {@link release} is called. */
  uri: string
  /**
   * Delete it.
   *
   * Idempotent, and scoped to this export's own output: it removes the file
   * this call produced and nothing else. Calling it twice, or after the file
   * has already gone, is not an error.
   *
   * Nothing does this for you. The adapter cannot know when a host has finished
   * previewing, sharing or uploading the result, so it does not guess — and a
   * temporary that vanished under a share sheet would be worse than one that
   * lingers until the cache is cleared.
   */
  release(): Promise<void>
}

/** @experimental */
export interface VideoExportFileResult {
  kind: 'file'
  /** The path the caller asked for. Theirs; the adapter will not touch it. */
  uri: string
}

/**
 * A file that now belongs to the device's media collection.
 *
 * The uri is durable — it outlives the app, the cache and the temporary the
 * export produced — which is the whole point of saving. `location` is a folder
 * a person can be told about, not a path: an app-private directory is not
 * something to put on screen.
 *
 * @experimental
 */
export interface SavedMedia {
  /** A durable `content:` uri. */
  uri: string
  /** The filename in the user's collection. */
  displayName: string
  /** Where it landed, in terms a person recognises. */
  location: string
}

/**
 * Puts a finished export somewhere durable.
 *
 * Injected rather than imported, so the UI package needs no platform module and
 * a host can substitute its own destination. Failure must leave nothing partial
 * behind: a half-written item in a gallery is worse than no item.
 *
 * @experimental
 */
export interface MediaSaver {
  /** Publish `sourceUri`, or throw. Never leaves a partial item. */
  save(sourceUri: string): Promise<SavedMedia>
  /** Ask a running save to stop. Idempotent. */
  cancel(): void
}

/**
 * An export that failed while running.
 *
 * Distinct from {@link VideoExportRejected}, which means the project, the
 * destination or a resource was not something this adapter could encode — a
 * judgement made before any work. This one means the work started and the
 * platform failed: an encoder that could not be configured, a muxer that ran
 * out of space, a decoder that gave up on a source.
 *
 * Reporting one as the other is worse than an unhelpful message. "Unsupported"
 * sends a caller to change their project; "failed" sends them to retry, check
 * storage or report a bug. Carries the platform's own text so the second is
 * actionable.
 *
 * @experimental
 */
export class VideoExportFailed extends Error {
  readonly jobId: string
  /** The lifecycle point the failure was reported at. */
  readonly stage: string
  /** The platform's own description, unedited except for private paths. */
  readonly cause: string
  constructor(jobId: string, stage: string, cause: string) {
    super(`export failed during ${stage}: ${cause}`)
    this.name = 'VideoExportFailed'
    this.jobId = jobId
    this.stage = stage
    this.cause = cause
  }
}

/**
 * Encodes a project to a file.
 *
 * Takes the whole project rather than a stream of frames, so an adapter is free
 * to encode however it can — frame by frame, or by handing the work to a
 * platform compositor — while still going through the one time-aware
 * composition path that preview uses.
 */
export interface VideoExporter {
  export(
    project: VideoProject,
    spec: VideoExportSpec,
    onProgress?: (progress: VideoExportProgress) => void,
  ): Promise<VideoExportResult>
  /**
   * Ask a running export to stop.
   *
   * Idempotent, and a no-op when nothing is running. The export promise
   * rejects with {@link VideoExportCancelled} exactly once; no progress
   * arrives afterwards.
   */
  cancel(): void
}

/**
 * Everything a player or renderer needs injected.
 *
 * One object so a host wires its adapters once, and so a test can pass fakes
 * for all three without threading three arguments everywhere.
 */
export interface VideoRuntime {
  decoder: VideoDecoder
  clock: PlaybackClock
  exporter?: VideoExporter
}
