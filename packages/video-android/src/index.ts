/**
 * `@pictor/video-android` — optional Android video playback adapter.
 *
 * **Requires Android API 29 or higher.** Each step up was forced by the
 * pipeline rather than chosen: 26 for `HardwareBuffer` at all, 28 for
 * `Image.getHardwareBuffer()`, and 29 for the `ImageReader` overload that takes
 * `USAGE_GPU_SAMPLED_IMAGE` — without which Skia cannot sample the buffer and
 * nothing draws.
 * Installing this package raises a host's `minSdkVersion`; not installing it
 * leaves image-only consumers exactly where they were.
 *
 * The surface here is **internal** until the Pixel 7 measurements validate it.
 * Nothing is re-exported from a package a consumer installs by default.
 *
 * @experimental
 */
export {
  AUDIO_TIMESTAMP_STALE_NANOS,
  clockPosition,
  createClockState,
  driftAgainst,
  onAudioTimestamp,
  onPause,
  onRate,
  onResume,
  onSeek,
  type AudioTimestamp,
  type ClockState,
} from './clock'

export {
  createDriftMonitor,
  driftReport,
  markDiscontinuity,
  recordDrift,
  SETTLE_US,
  type DriftMonitor,
  type DriftReport,
} from './drift'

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

export { getVideoController, type VideoController } from './controller'

export { frameToImage, type SkiaImageFactory } from './skiaFrame'

export {
  AndroidVideoPlayer,
  type PlayerStats,
  type Tick,
  type VideoInfo,
} from './player'

export {
  admit,
  collect,
  counters,
  createRing,
  newestEligible,
  outstanding,
  present,
  retireAll,
  shouldPublish,
  supersede,
  DEFAULT_RING_CAPACITY,
  RETIRE_LAG_TICKS,
  type NativeFrame,
  type Presentation,
  type ReleaseFn,
  type Ring,
} from './presentation'

export { Media3, type Media3State } from './media3'

export {
  beginPhase,
  observe,
  recoveryFrames,
  CONVERGED_RUN,
  MAX_RECOVERY_SAMPLES,
  type Phase,
  type PhaseState,
} from './convergence'
