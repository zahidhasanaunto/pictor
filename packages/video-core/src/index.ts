/**
 * `@pictor-sdk/video-core` — the headless video timeline.
 *
 * Pure TypeScript: no React Native, no Skia, no native code, and no dependency
 * on `@pictor-sdk/core`. It runs and is fully testable in plain Node.
 *
 * @experimental Every export here may change before 1.0.
 */
export {
  clampMicros,
  formatMicros,
  frameToMicros,
  isDuration,
  isMicros,
  microsToFrame,
  microsToSeconds,
  secondsToMicros,
  MAX_TIMELINE_MICROS,
  MICROS_PER_MILLISECOND,
  MICROS_PER_SECOND,
  type Micros,
} from './time'

export {
  equalValue,
  isJsonValue,
  MAX_JSON_DEPTH,
  type JsonObject,
  type JsonValue,
} from './json'

export {
  VIDEO_IDENTITY,
  type AudioItem,
  type DurationPolicy,
  type MediaMetadata,
  type MediaSource,
  type Size,
  type VideoClip,
  type VideoCommand,
  type VideoDispatch,
  type VideoOverlay,
  type VideoProject,
  type VideoTransform,
} from './types'

export {
  autoscrollVelocity,
  centeredClipRect,
  centeredContentWidthPx,
  centeredPlayheadX,
  centeredScrollPx,
  centeredTimeAtX,
  panToTime,
  clampZoom,
  clipRect,
  playheadX,
  pxToUs,
  snapTime,
  trimHandleRects,
  trimTo,
  usToPx,
  visibleRange,
  zoomAbout,
  MAX_AUTOSCROLL_PX_PER_SECOND,
  MAX_PX_PER_SECOND,
  MIN_PX_PER_SECOND,
  type Span,
  type TimelineViewport,
  snapRasterBounds,
  type Rect,
} from './geometry'

export {
  availablePreviewRates,
  composeRate,
  playIntent,
  END_EPSILON_US,
  MAX_PLAYBACK_RATE,
  MIN_PLAYBACK_RATE,
  PLAYBACK_STATE,
  type ComposedRate,
  type PlayIntent,
} from './playbackRate'

export { createVideoId } from './id'

export {
  createThumbnailPolicy,
  prioritise,
  thumbnailKey,
  thumbnailTimes,
  type AbortLike,
  type Thumbnail,
  type ThumbnailLookup,
  type ThumbnailPolicy,
  type ThumbnailPolicyOptions,
  type ThumbnailProvider,
  type ThumbnailRequest,
  type ThumbnailWindow,
  type VisibleRange,
} from './thumbnails'

export {
  createAudioItem,
  createVideoClip,
  createVideoOverlay,
  createVideoProject,
  DEFAULT_PHOTO_MICROS,
  VIDEO_SCHEMA_VERSION,
} from './project'

export {
  activeAt,
  audioDuration,
  canHoldClip,
  clampTrim,
  clipAt,
  clipDuration,
  durationPolicyOf,
  layout,
  projectDuration,
  sequenceDuration,
  sourceDuration,
  sourceToTimeline,
  splitPoint,
  timelineToSource,
  DEFAULT_DURATION_POLICY,
  MIN_CLIP_MICROS,
  type ActiveItems,
  type ClipPlacement,
  type PlayheadClip,
} from './timeline'

export {
  playableDuration,
  clipIdForWindow,
  isPlayableWindow,
  playlistOf,
  projectTimeToWindow,
  windowToProjectTime,
  type PlaylistItem,
  type PlaylistResult,
  type UnsupportedSource,
  type WindowPosition,
} from './playlist'

export {
  assignAudioLanes,
  assignOverlayLanes,
  overlayEndUs,
  overlayLaneCount,
  spanContains,
  spansOverlap,
  type OverlayLane,
} from './overlayLanes'

export {
  commitOverlaySpan,
  moveOverlaySpan,
  sameSpan,
  trimOverlayEnd,
  trimOverlayStart,
  type OverlaySpan,
} from './overlayTiming'

export {
  hitTestOverlays,
  overlayLocalPoint,
  withinSize,
  type OverlayHit,
  type ProjectPoint,
} from './overlayHitTest'

export type { OverlayTransformDraft } from './scene'

export {
  ANIMATED_MAX_FRAMES,
  ANIMATED_MAX_LOOP_US,
  ANIMATED_MIN_FRAME_DELAY_US,
  ANIMATED_NORMALISED_FRAME_DELAY_US,
  ANIMATED_RASTER_BUDGET_BYTES,
  animatedFrameAt,
  animatedFrameBoundaries,
  animatedFrameResourceId,
  parseGifFrameSchedule,
  validateAnimatedFrameSchedule,
  type AnimatedFrameSchedule,
  type AnimatedScheduleFailure,
  type AnimatedScheduleResult,
  type GifScheduleResult,
} from './animatedImage'

export {
  resolveVideoScene,
  sceneClipIdForWindow,
  sceneMatrixFor,
  SCENE_IDENTITY,
  VIDEO_SCENE_VERSION,
  type ResolveSceneOptions,
  type SceneClear,
  type SceneCommand,
  type SceneMatrix,
  type SceneOverlay,
  type SceneVideo,
  type VideoScene,
} from './scene'

export {
  compileVideoSceneProgram,
  segmentIndexAt,
  validateSceneProgram,
  VIDEO_SCENE_PROGRAM_VERSION,
  VIDEO_SCENE_PROGRAM_SCENE_VERSION,
  type VideoSceneProgram,
  type VideoSceneSegment,
} from './sceneProgram'

export {
  AUDIO_DECLICK_US,
  AUDIO_MIX_RULE,
  compileAudioMixProgram,
  gainAt,
  validateAudioMixProgram,
  VIDEO_AUDIO_MIX_VERSION,
  type AudioGainRamp,
  type AudioMixProgram,
  type AudioMixSpan,
} from './audioMix'

export {
  decodeFrameMarker,
  decodeMarkerColumn,
  encodeFrameMarker,
  frameMarkerRegion,
  markerFrameContent,
  markerParity,
  MARKER_FRAME,
  type MarkerColumnReading,
  type MarkerFrameContent,
  type MarkerParity,
  FRAME_MARKER,
  FRAME_MARKER_BLOCKS,
  FRAME_MARKER_RANGE,
  type MarkerFailure,
  type MarkerReading,
  type MarkerRegion,
} from './frameMarker'

export {
  planClipShards,
  resampleClip,
  validateResampleRequest,
  VIDEO_RESAMPLE_VERSION,
  type ClipShard,
  type ResamplePlan,
  type ResampleRequest,
  type ResampledFrame,
} from './resample'

export { reduceVideo } from './reducer'

export {
  createVideoStore,
  type VideoEditorState,
  type VideoStore,
} from './store'

export {
  VideoProvider,
  useVideoClips,
  useVideoEditor,
  useVideoFrameAtPlayhead,
  useVideoLayout,
  useVideoPlayhead,
  useVideoProject,
  useVideoSelection,
  useVideoSelector,
  useVideoStore,
  type VideoProviderProps,
} from './react'

export {
  createVideoHistory,
  VIDEO_HISTORY_CAP,
  type VideoHistory,
} from './history'

export {
  SESSION_VERSION,
  deserializeSession,
  serializeSession,
  type SessionRestore,
  type VideoSession,
} from './session'

export {
  deserializeVideo,
  runVideoMigrations,
  serializeVideo,
  VIDEO_MIGRATIONS,
  VideoDeserializeError,
  VideoSerializeError,
  type VideoMigration,
} from './serialize'

export {
  describeIssues,
  isValidProject,
  validateProject,
  type ValidationIssue,
} from './validate'

export {
  type DecodedFrame,
  type PlaybackClock,
  type PlaybackState,
  type VideoDecoder,
  type ExportSourceContext,
  type MediaSaver,
  type SavedMedia,
  VideoExportCancelled,
  VideoExportFailed,
  type VideoExportFileResult,
  type VideoExportResult,
  type VideoExportTemporaryResult,
  type VideoExportDestination,
  type VideoExportFileDestination,
  type VideoExportTemporaryDestination,
  VideoExportStalled,
  type VideoExporter,
  type VideoExportProgress,
  type VideoExportSpec,
  type VideoRuntime,
} from './contracts'
export {
  acceptAudioSource,
  isSupportedAudioMime,
  SUPPORTED_AUDIO_MIME_TYPES,
} from './audioAcquisition'
export type {
  AcceptAudioOptions,
  AudioAcceptance,
  AudioProbe,
} from './audioAcquisition'
export {
  audioGainToPercent,
  audioPercentToGain,
  audioSpanLength,
  clampAudioFades,
  clampAudioGain,
  commitAudioSpan,
  moveAudioSpan,
  sameAudioSpan,
  trimAudioEnd,
  trimAudioStart,
} from './audioTiming'
export type { AudioSpan } from './audioTiming'
