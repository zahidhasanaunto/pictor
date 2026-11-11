/**
 * `@pictor-sdk/video-skia` — time-aware Skia presentation for Pictor video.
 *
 * Zero native code. It wraps the persistent external-OES texture the Android
 * adapter publishes as one long-lived `SkImage` and describes its crop and
 * orientation; decoding, the clock and frame pairing belong to
 * `@pictor-sdk/video-android`, and this package never reaches for them.
 *
 * @experimental Every export here may change before 1.0.
 */

export {
  emptyFrameLoopCounters,
  emptyTickAccounting,
  frameLoopShouldRun,
  frameLoopTransitions,
  noteFrameLoopDecision,
  tickAccountingHolds,
  unaccountedTicks,
  frameLoopTransition,
  type FrameLoopConditions,
  type FrameLoopCounters,
  type FrameLoopTransitionRecord,
  type TickAccounting,
} from './frameLoop'

export {
  applySceneMatrix,
  applyTransformList,
  colorFromHex,
  composeOutcomeRank,
  composeVideoFrame,
  drawSceneOverlay,
  drawSceneVideo,
  isIdentitySceneMatrix,
  sceneOverlayIds,
  type ComposeOutcome,
  type VideoFrameRequest,
  type VideoFrameSource,
  type VideoSceneResources,
} from './composeFrame'

export {
  cachedMeasurement,
  createOverlayMeasurementCache,
  createOverlayRegistry,
  rememberMeasurement,
  pruneOverlayMeasurements,
  rendererForType,
  revisionOf,
  type CacheEntry,
  duplicateOverlayTypes,
  isDrawableSize,
  type OverlayMeasurement,
  type OverlayMeasurementCache,
  type OverlayRegistry,
  type OverlayExportContext,
  type OverlayRasterSink,
  type OverlayExportPreparation,
  type OverlayExportResource,
  type OverlayRenderContext,
  type OverlayRenderer,
  type SharedRevision,
} from './overlays'

export {
  useComposedVideoFrame,
  type ComposedFrame,
  type ComposedFrameOptions,
} from './useComposedFrame'

export {
  useExternalTexture,
  SampleField,
  SUBMISSION_RING,
  type SubmissionRecord,
  type FrameTimings,
  type ExternalTextureFrame,
  type ExternalTextureOptions,
  type ExternalTextureSurface,
} from './useExternalTexture'

export {
  DESTINATION_CORNERS,
  decodeTextureMatrix,
  isUsableMatrix,
  mapCorner,
  mapCorners,
  textureTransformFor,
  type Corner,
  type TextureMapping,
  type TextureTransformList,
} from './textureMatrix'

export {
  externalTextureInfo,
  textureTransform,
  GL_NOT_PROTECTED,
  GL_RGBA8,
  GL_TEXTURE_2D,
  GL_TEXTURE_EXTERNAL_OES,
  type ExternalTextureInfo,
  type TextureTransform,
} from './externalTexture'

export {
  describeResourceProblem,
  prepareOverlayExports,
  prepareProgramOverlayExports,
  type OverlayExportPlan,
} from './overlayExport'

export { animatedFrameSignature, composedFrameKeyMatches } from './animatedPreview'

export {
  animatedFrameResources,
  createAnimatedImageOverlayRenderer,
  type AnimatedFrameResource,
  type AnimatedOverlayRenderer,
  type AnimatedOverlayRendererOptions,
  type DecodedAnimatedImage,
} from './animatedOverlay'

export {
  RetentionLayer,
  runRetentionCycle,
  type RetentionCycleResult,
  type RetentionLayerValue,
} from './retentionProbe'
