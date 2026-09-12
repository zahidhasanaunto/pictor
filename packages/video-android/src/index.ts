/**
 * `@pictor-sdk/video-android` — optional Android video playback adapter.
 *
 * Playback is Media3's ExoPlayer rendering into a persistent external-OES
 * `SurfaceTexture`; the renderer keeps one texture and one `SkImage` for the
 * whole session and composes them with the rest of the document in Skia. No
 * frame crosses the JS thread.
 *
 * **Requires Android API 29 or higher**, which is conservative: the surviving
 * path needs 24, and 29 is held only until something older than the one device
 * here can actually run it. Installing this package raises a host's
 * `minSdkVersion`; not installing it leaves image-only consumers exactly where
 * they were.
 *
 * The surface here is **internal** until the Pixel 7 measurements validate it.
 * Nothing is re-exported from a package a consumer installs by default.
 *
 * @experimental
 */
export {
  createMemoryGuard,
  describeTrip,
  observeMemory,
  DEFAULT_CEILING_BYTES,
  DEFAULT_RISE_BYTES,
  DEFAULT_WINDOW_SAMPLES,
  type MemoryGuard,
} from './memoryGuard'

export {
  createSyncTrace,
  distribution,
  expectedPtsAt,
  record as recordTick,
  syncReport,
  type Distribution,
  type SyncReport,
  type SyncTrace,
  type TickSample,
} from './syncTrace'

export { AndroidVideoPlayer } from './player'

export { Media3, type Media3State } from './media3'

export {
  NO_SURFACE,
  afterPrepare,
  idlePlaylistSession,
  isCurrentGeneration,
  retireSurface,
  shouldPrepare,
  type PlaylistIntent,
  type PlaylistSession,
} from './playlistSession'

export {
  createSurfaceOwner,
  nextOwnerToken,
  resetSurfaceOwnerForTests,
  surfaceOwner,
  type SurfaceCreateResult,
  type SurfaceOwner,
  type SurfaceOwnerEffects,
  type SurfaceReadiness,
} from './surfaceOwner'

export {
  useVideoSurface,
  videoSurfaceSlot,
  type VideoSurface,
  type VideoSurfaceHandle,
  type VideoSurfaceOptions,
} from './useVideoSurface'

export {
  useCompositionPlayback,
  type CompositionPlayback,
  type CompositionPlaybackState,
  type UseCompositionPlaybackOptions,
} from './useCompositionPlayback'

export {
  useMedia3Playback,
  type Media3Playback,
  type UseMedia3PlaybackOptions,
} from './useMedia3Playback'

export {
  createAndroidThumbnailProvider,
  thumbnailCounters,
  type AndroidThumbnailOptions,
} from './thumbnailProvider'

export {
  beginPhase,
  observe,
  recoveryFrames,
  CONVERGED_RUN,
  MAX_RECOVERY_SAMPLES,
  type Phase,
  type PhaseState,
} from './convergence'

export {
  createMedia3VideoExporter,
  VideoExportRejected,
  type Media3ExporterOptions,
  type OverlayPreparationResult,
  type OverlayResourceDescriptor,
} from './exporter'

export {
  createPlaybackLifecycle,
  type PlaybackLifecycle,
  type PlaybackLifecycleEffects,
  type PlaybackStopReason,
} from './playbackLifecycle'
export {
  RECOVERY_GRACE_MS,
  classifyStall,
  shouldRecover,
  type RecoverySample,
  type StallKind,
} from './surfaceRecovery'

export {
  EXPORT_STAGES,
  createExportJobs,
  type ExportJob,
  type ExportJobs,
  type ExportJobsOptions,
  type ExportStage,
} from './exportJob'

export {
  MAX_OBSERVED_HEARTBEAT_GAP_MS,
  STALL_GRACE_MS,
  createProgressReporter,
  createStallWatchdog,
  planProgressWeights,
  type ProgressPlan,
  type ProgressPlanInput,
  type ProgressReporter,
  type ProgressReporterOptions,
  type ShardPlan,
  type StallVerdict,
  type StallWatchdog,
  type StallWatchdogOptions,
} from './exportProgress'

export {
  createMediaStoreSaver,
  shareSavedMedia,
  sweepPendingMediaSaves,
  MediaSaveCancelled,
  MediaSaveFailed,
} from './mediaStore'

export {
  createOverlayStagingSink,
  installOverlayStaging,
  measureStagingStall,
  sweepOverlayStaging,
  type OverlayStagingSink,
  type StagedRaster,
} from './overlayStaging'
export { probeAudioSource } from './audioProbe'
export type { AudioProbeFailure, AudioProbeResult } from './audioProbe'
export {
  ingestManagedSource,
  managedSourceLedger,
  managedSourceList,
  seedManagedSourceForGate,
  sweepManagedSourcesRawForGate,
  managedSourceToken,
  releaseManagedSource,
  sweepManagedSources,
} from './managedSources'
export type { IngestResult, ManagedSource, ManagedSourceFailure } from './managedSources'
export {
  cancelPreviewMix,
  preparePreviewMix,
  previewMixKey,
  previewMixLedger,
  releasePreviewMix,
  sweepPreviewMixes,
} from './previewMix'
export type { PreparedMix, PreviewMixResult } from './previewMix'
export {
  PREVIEW_DRIFT_TOLERANCE_US,
  decidePreviewAudio,
  previewAudioNeeded,
  previewProgramJson,
} from './previewAudioSession'
export type {
  PreviewAudioDecision,
  PreviewAudioInputs,
  PreviewAudioStatus,
} from './previewAudioSession'
export {
  PHASE_MARK_PREFIX,
  summarisePhases,
  type PhaseReport,
  type PhaseSummary,
} from './tracePhases'
export {
  compositionSpikeSpec,
  spikePause,
  spikePlay,
  spikeRelease,
  spikeSeek,
  spikeClaim,
  spikeDrain,
  spikeStart,
  spikeState,
  type CompositionSpikeItem,
  type CompositionSpikeSpec,
  type CompositionSpikeState,
  type SpikeSample,
} from './compositionSpike'
export {
  classifyExcursions,
  offsetAt,
  windowAround,
  SPIKE_TOLERANCE_US,
  type Excursion,
  type ExcursionCause,
  type ExcursionReport,
} from './spikeExcursions'
export {
  PREVIEW_OUTPUT_FPS,
  PREVIEW_TOLERANCE_US,
  checkCadence,
  type CadenceClip,
  type CadenceResult,
  type Verdict,
} from './previewCadence'
export {
  scoreSubmissions,
  traceSeam,
  traceStartup,
  traceSubmission,
  type ScoredSubmission,
  type SubmissionRecord,
  type SubmissionReport,
  type SeamStage,
  type StartupRow,
  type StartupTrace,
  type SeamTrace,
  type SubmissionTrace,
  type TraceRow,
} from './submissionScoring'
export { usePreviewAudio } from './usePreviewAudio'
export { previewAudioDiagnostics } from './previewAudioDiagnostics'
export type { PreviewAudioDiagnostics } from './previewAudioDiagnostics'
export type { PreviewAudioBinding, UsePreviewAudioOptions } from './usePreviewAudio'
export { mixSpanContext, resolveMixSources } from './mixSources'
export type { ResolvedMixSources } from './mixSources'
export { ENCODER_GATE_FIXTURES, runEncoderGate } from './encoderGate'
export type { EncoderGateResult } from './encoderGate'
export {
  armPreviewTrace,
  drainAllPreviewTrace,
  drainPreviewTrace,
  markPreviewTrace,
  muteSourceAudio,
  previewCodecLedger,
  previewFramePipeline,
  previewParts,
  setPreviewParts,
  previewSyncCounters,
  stopPreviewForHost,
  summariseOffsets,
} from './previewTrace'
export type { PreviewParts, TraceEvent, TracePage } from './previewTrace'
