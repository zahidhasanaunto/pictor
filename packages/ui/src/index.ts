export { Editor, CanvasStage, mergeSlots, type CanvasStageProps, type EditorProps, type EditorSlots } from './Editor'
export { TopBar, type TopBarProps } from './components/TopBar'
export { ToolRail } from './components/ToolRail'
export { ToolPanelHost, resolvePanel } from './ToolPanelHost'
export { FilterStrip, useBaseImageLayer } from './panels/FilterStrip'
export { useTargetImageLayer } from './panels/useTargetImageLayer'
export { AddPhotoPanel } from './panels/AddPhotoPanel'
export {
  createAddPhotoController,
  InvalidImageResultError,
  type AddPhotoController,
  type AddPhotoControllerOptions,
} from './panels/addPhotoController'
export { HostCallbacksProvider, useHostCallbacks, type HostCallbacks } from './hostCallbacks'
export { AdjustPanel } from './panels/AdjustPanel'
export { CropPanel } from './panels/CropPanel'
export {
  canvasSizeForAspect,
  centeredCropForAspect,
  radiansToStraighten,
  straightenToRadians,
  STRAIGHTEN_LIMIT,
} from './panels/cropMath'
export { Slider, type SliderProps } from './components/Slider'
export { StraightenRuler, type StraightenRulerProps } from './components/StraightenRuler'
export { defaultTheme, mergeTheme, useTheme, ThemeContext, type EditorTheme, type PartialTheme } from './theme'
export { EditorGestures, type EditorGesturesProps } from './gestures/EditorGestures'
export { LayerGestureSurface, type LayerGestureSurfaceProps } from './gestures/LayerGestureSurface'
export { InteractionGuides, type InteractionGuidesProps } from './gestures/InteractionGuides'
export {
  StoryMediaGestureSurface,
  useBaseMediaLayer,
  type StoryMediaGestureSurfaceProps,
} from './gestures/StoryMediaGestureSurface'
export { resolveGestureSurface, type GestureSurfaceKind } from './gestures/routing'
export { MediaPanel } from './panels/MediaPanel'
// The worklet twins, the slider's detent maths, the built-in panel registry and
// the composer's keyboard arithmetic stay internal. Unlike the panels and
// surfaces above — which exist to be picked apart, so their broad surface is
// deliberate — these describe how one component is wired, and a consumer
// replacing that component replaces the wiring too. Their tests import by path.
export { CropGestureSurface, type CropGestureSurfaceProps } from './gestures/CropGestureSurface'
export { CropGrid } from './gestures/CropGrid'
export { InteractionProvider, useInteractionState } from './gestures/interactionState'
export {
  createGestureController,
  type GestureController,
  type GestureControllerOptions,
  type GestureMetrics,
  type GestureSnapEvent,
} from './gestures/controller'
// Convenience re-exports so consumers of the default UI need one import
export { POST_PROFILE, STORY_PROFILE } from '@pictor-sdk/core'
export {
  TextComposer,
  TextComposerHost,
  type TextComposerProps,
} from './composer/TextComposer'
export {
  useTextSession,
  type TextSessionController,
  type UseTextSessionOptions,
} from './composer/useTextSession'
export { TextPanel } from './panels/TextPanel'
export { DrawPanel } from './panels/DrawPanel'
export { StickerPanel, type StickerAsset } from './panels/StickerPanel'
export { LayersPanel } from './panels/LayersPanel'
export { LayoutPanel } from './panels/LayoutPanel'
export { layoutCells, cellToTransformPatch, type LayoutCell, type LayoutPreset } from './panels/layoutMath'
export { layoutCellBounds, layoutCellBox, fitImageToLayoutCell, type LayoutCropOptions, type LayoutImageFit } from './panels/layoutMath'
export { DrawingSurface, DEFAULT_BRUSH } from './gestures/DrawingSurface'
export { createDrawController, type BrushConfig, type DrawController } from './gestures/drawController'
export { UiStateProvider, useUiState, createUiStateStore, type UiStateStore } from './uiState'
