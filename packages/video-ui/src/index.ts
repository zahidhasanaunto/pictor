/**
 * `@pictor-sdk/video-ui` — customizable timeline components for Pictor video.
 *
 * Built only on the public headless API of `@pictor-sdk/video-core`, exactly as
 * `@pictor-sdk/ui` is built on `@pictor-sdk/core`. Every component takes render props
 * and style props, and none of them is required: a host that wants its own
 * timeline uses the hooks, the geometry and the interaction functions directly
 * and drops this package entirely.
 *
 * Zero native code and no Skia dependency — the timeline is React Native views
 * over pure arithmetic. Video *composition* is `@pictor-sdk/video-skia`'s job, and
 * playback belongs to whichever adapter the host installed: the transport calls
 * back rather than driving a player itself.
 *
 * @experimental Every export here may change before 1.0.
 */

export {
  DEFAULT_SPACING,
  NO_INSETS,
  PREVIEW_ASPECT,
  REFERENCE_INSETS,
  REFERENCE_VIEWPORT,
  editorLayout,
  type EditorInsets,
  type EditorLayout,
  type EditorLayoutInput,
  type EditorSpacing,
  type Rect,
} from './editorLayout'

export {
  VideoEditorShell,
  rectStyle,
  type VideoEditorShellProps,
} from './VideoEditorShell'

export {
  TRANSPORT,
  transportLayout,
  type TransportLayout,
  type TransportMetrics,
} from './transportLayout'

export {
  MAX_SPEED,
  MIN_SPEED,
  SPEED_DETENTS,
  UNITY_FRACTION,
  formatSpeed,
  fractionAtSpeed,
  speedAtFraction,
} from './speedCurve'

export {
  createSpeedSession,
  durationAtSpeed,
  type SpeedSession,
} from './speedSession'

export { VideoSpeedBand, type VideoSpeedBandProps } from './VideoSpeedBand'

export {
  MAX_AHEAD_MS,
  advancePlayhead,
  useAnimatedPlayhead,
  type AnimatedPlayhead,
  type AnimatedPlayheadOptions,
  type PlayheadAnchor,
} from './useAnimatedPlayhead'

export {
  SEEK_INTERVAL_MS,
  TOUCH_SLOP,
  addPointer,
  canonicalViewportX,
  decideGesture,
  scrubTimeAt,
  trackTranslateX,
  handleAtViewportX,
  handleRectFor,
  idleArena,
  recognise,
  releaseArena,
  releaseIfOwner,
  removePointer,
  touchDown,
  useTimelineGestures,
  type ArenaState,
  type GestureContext,
  type GestureCounters,
  type GestureDecision,
  type GestureOwner,
  type GestureProbe,
  type HandleAnchor,
  type TimelineGestureMode,
  type TimelineGestureOptions,
  type TimelineGestures,
} from './useTimelineGestures'

export {
  REORDER_CARD,
  VideoReorderCard,
  VideoReorderSheet,
  type VideoReorderCardProps,
  type VideoReorderSheetProps,
} from './VideoReorderSheet'

export {
  createReorderSession,
  type ReorderSession,
} from './reorderSession'

export { createReorderDrag, type ReorderDrag } from './reorderDrag'

export {
  EMPHASIS,
  SCRIM,
  TYPE,
  editorTokens,
  type EditorTokens,
} from './tokens'

export {
  RULER,
  VideoTimeRuler,
  type VideoTimeRulerProps,
} from './VideoTimeRuler'

export {
  MIN_LABEL_SPACING,
  centeredContentX,
  rulerTicks,
  tickIntervalUs,
  tickLabel,
  windowAnchorUs,
  type RulerTick,
  type RulerTicksInput,
} from './rulerTicks'

export {
  ADD_MEDIA,
  UTILITY_ROW,
  VideoAddMediaButton,
  VideoUtilityRow,
  type VideoAddMediaButtonProps,
  type VideoUtilityRowProps,
} from './VideoUtilityRow'

export {
  IconAudio,
  IconCheck,
  IconChevronRight,
  IconClips,
  IconClose,
  IconDelete,
  IconDuplicate,
  IconPause,
  IconPlay,
  IconPlus,
  IconRateFast,
  IconRateNormal,
  IconRateSlow,
  IconRedo,
  IconReorder,
  IconSpeed,
  IconSplit,
  IconText,
  IconUndo,
  type IconProps,
} from './icons'

export {
  anchorAt,
  canonicalRowX,
  cardUnderRowX,
  draggedCardCentre,
  slotCentre,
  slotPitch,
  targetSlot,
  type ReorderDragAnchor,
  type ReorderRowMetrics,
} from './reorderGeometry'

export {
  SELECTION_BORDER,
  TRIM_HANDLE_WIDTH,
  trimHandleContentX,
  type DrawnHandle,
  VideoCenteredTimeline,
  type VideoCenteredTimelineProps,
} from './VideoCenteredTimeline'

export {
  VideoPreviewStage,
  fitInStage,
  type VideoPreviewStageProps,
} from './VideoPreviewStage'

export {
  VideoBarAction,
  VideoToolRail,
  VideoTopBar,
  type VideoBarActionProps,
  type VideoToolItem,
  type VideoToolRailProps,
  type VideoTopBarProps,
} from './VideoToolRail'

export {
  VideoTimeline,
  type VideoTimelineProps,
} from './VideoTimeline'

export {
  VideoTransport,
  type VideoTransportActions,
  type VideoTransportProps,
  type VideoTransportState,
} from './VideoTransport'

export {
  VideoClipItem,
  VideoPlayhead,
  VideoThumbnailStrip,
  VideoTrack,
  VideoTrimHandles,
  playheadPosition,
  resolveTheme,
  type TimelineTheme,
  type VideoClipItemProps,
  type VideoPlayheadProps,
  type VideoThumbnailStripProps,
  type VideoTrackProps,
  type VideoTrimHandlesProps,
} from './components'

export {
  useThumbnails,
  type ThumbnailMap,
  type UseThumbnailsOptions,
} from './useThumbnails'

export {
  applyAutoscroll,
  clipAtX,
  dragAutoscroll,
  reorderTargetIndex,
  snapEdges,
  timeAtX,
  trimAtX,
  type TrimDrag,
} from './interactions'

export {
  createTrimSession,
  trimBounds,
  trimDraftAt,
  trimDraftDuration,
  type TrimAnchor,
  type TrimDraft,
  type TrimSession,
} from './trimSession'
export {
  IDLE_TRIM,
  badgeText,
  formatMicrosWorklet,
  trimShift,
  trimWidthDelta,
  type TrimVisual,
  type TrimVisualValue,
} from './trimVisual'

export {
  filmstripRange,
  filmstripSourceAt,
  filmstripTranslate,
  filmstripWidth,
  filmstripX,
  type FilmstripOrigin,
} from './trimFilmstrip'

export { useExportSession } from './useExportSession'
export { VideoExportSheet, type VideoExportSheetProps } from './VideoExportSheet'
export { VideoClipList, type VideoClipListProps } from './VideoClipList'
export {
  createExportSession,
  type ExportFailure,
  type ExportFailureKind,
  type ExportPhase,
  type ExportSession,
  type ExportSessionOptions,
  type ExportSessionState,
} from './exportSession'

export {
  ANNOUNCE_GAP_MS,
  MIN_TOUCH_TARGET_DP,
  TRIM_STEP_US,
  announceTrim,
  clipListFocus,
  createAnnouncer,
  describeClips,
  describeTrimHandle,
  focusAfterDelete,
  progressMilestone,
  reorderTarget,
  trimStep,
  zoomStep,
  type Announcer,
  type ClipListEvent,
  type ClipListFocus,
  type ClipSemantics,
  type ClipSemanticsOptions,
  type HandleSemantics,
  type TimelineActionName,
} from './timelineSemantics'

export {
  clipWindow,
  isEmptyRange,
  sameWindow,
  type ClipExtent,
  type ClipRange,
  type ClipWindow,
  type ClipWindowInput,
} from './clipWindow'

export {
  TIMELINE_DIAGNOSTICS,
  countEvent,
  countLevel,
  resetTimelineCounters,
  setLevel,
  timelineCounters,
  type TimelineCounters,
} from './timelineCounters'

export {
  createRevealCoordinator,
  monotonicNow,
  REVEAL_DEADLINE_MS,
  REVEAL_TOLERANCE_US,
  type PendingReveal,
  type RevealCoordinator,
  type RevealCoordinatorOptions,
  type RevealOutcome,
  type RevealRevision,
  type RevealTargets,
} from './revealSession'

export {
  VideoTextTrack,
  TEXT_NUDGE_US,
  type TextBarAction,
  type TextTrackDraft,
  type VideoTextTrackProps,
} from './VideoTextTrack'

export {
  MIN_BAR_WIDTH,
  barDraftShift,
  dragToMicros,
  textBarRect,
  textBarRects,
  type TextBarRect,
} from './textTrackGeometry'

export {
  PLACEMENT_BOUND,
  clampOverlayTransform,
  commitOverlayTransform,
  draftOverlayTransform,
  overlaySpanCommand,
  overlayTransformChanged,
  overlayTransformCommand,
  type OverlayTransform,
} from './overlayTransformSession'

export { VideoTextSelectionLayer } from './VideoTextSelectionLayer'

export {
  overlayLabel,
  overlayScreenBoxes,
  previewPointToProject,
  selectionForTap,
  textCommandsAt,
  type FittedRect,
  type OverlayScreenBox,
  type PreparedSizes,
} from './textSelection'

export {
  clearTrimDraft,
  injectTrimDraft,
  type TrimDraftInjection,
  type TrimDraftRefusal,
} from './trimDraftInjector'

export {
  VideoTextSheet,
  type TextSheetFace,
  type VideoTextSheetProps,
} from './VideoTextSheet'
export {
  AUDIO_FADE_STEP_US,
  AUDIO_NUDGE_US,
  AUDIO_VOLUME_STEP,
  VideoAudioTrack,
} from './VideoAudioTrack'
export type { AudioTrackDraft, VideoAudioTrackProps } from './VideoAudioTrack'
export {
  AUDIO_FADE_PRESETS_US,
  audioActionCommand,
  audioFadeCycleCommand,
  audioDragTo,
  audioFadeCommand,
  audioGainCommand,
  audioSpanCommand,
  audioSpanOf,
  duplicateAudioItem,
} from './audioTrackSession'
export type { AudioBarAction, AudioDragKind } from './audioTrackSession'
