/**
 * `@pictor-sdk/video-ios` — iOS video playback and export for Pictor.
 *
 * The Apple counterpart to `@pictor-sdk/video-android`, and deliberately not a
 * translation of it. Android publishes a persistent external-OES texture and
 * hands Skia a long-lived `SkImage` over it; there is no such thing on iOS,
 * where Skia runs on Metal. What crosses instead is a decoded `SkImage` per
 * frame, which is the type the shared composition path already draws — so the
 * timeline, the scene resolver, history, text, music and the export contracts
 * are reused rather than reimplemented.
 *
 * @experimental Every export here may change before 1.0.
 */

export { nativeVideoIos, type NativeVideoIos } from './native'

export {
  createIosVideoExporter,
  VideoExportRejected,
  type IosExporterOptions,
} from './exporter'

export { laneCountOf, musicSpansFor, type IosAudioSpan } from './exportAudio'

export { createIosRasterSink, type IosRasterSink } from './rasterSink'

export {
  createIosThumbnailProvider,
  type IosThumbnailOptions,
} from './thumbnailProvider'

export {
  ingestManagedSource,
  probeAudioSource,
  releaseManagedSource,
  type AudioProbeFailure,
  type AudioProbeResult,
  type IngestResult,
  type ManagedSource,
} from './audioSources'

export {
  overlayLayersFor,
  type IosOverlayLayer,
  type OverlayPreparationResult,
  type OverlayResourceDescriptor,
} from './exportOverlays'

export {
  backgroundHexOf,
  clipsFromProject,
  type ProjectClipsResult,
} from './projectClips'

export {
  settleToleranceUs,
  useIosComposition,
  type IosComposition,
} from './useIosComposition'

export { useIosVideoFrame } from './useIosVideoFrame'

export {
  clipAt,
  compositionDurationUs,
  type CompositionClip,
  type PulledFrame,
} from './composition'

export {
  msFromUs,
  usFromMillis,
  wrapSkiaVideo,
  type IosVideoSource,
  type SkiaVideoLike,
  type VideoRotation,
} from './videoSource'
