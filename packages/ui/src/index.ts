export { Editor, CanvasStage, mergeSlots, type CanvasStageProps, type EditorProps, type EditorSlots } from './Editor'
export { TopBar, type TopBarProps } from './components/TopBar'
export { ToolRail } from './components/ToolRail'
export { ToolPanelHost, resolvePanel, BUILTIN_PANELS } from './ToolPanelHost'
export { FilterStrip, useBaseImageLayer } from './panels/FilterStrip'
export { AdjustPanel } from './panels/AdjustPanel'
export { CropPanel } from './panels/CropPanel'
export {
  canvasSizeForAspect,
  centeredCropForAspect,
  radiansToStraighten,
  straightenToRadians,
  STRAIGHTEN_LIMIT,
} from './panels/cropMath'
export { Slider, applyDetent, type SliderProps } from './components/Slider'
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
export {
  composeLayerGestureUI,
  type WorkletBase,
  type WorkletInput,
  type WorkletPrevSnap,
  type WorkletTransform,
} from './gestures/layerGestureWorklet'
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
export { POST_PROFILE, STORY_PROFILE } from '@pictor/core'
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
export {
  composerContentHeight,
  composerInsets,
  isCurrentSession,
  HIDDEN_KEYBOARD,
  type ComposerInsets,
  type KeyboardFrame,
} from './composer/keyboardLayout'
export { TextPanel } from './panels/TextPanel'
export { DrawPanel } from './panels/DrawPanel'
export { StickerPanel, type StickerAsset } from './panels/StickerPanel'
export { LayersPanel } from './panels/LayersPanel'
export { LayoutPanel } from './panels/LayoutPanel'
export { layoutCells, cellToTransformPatch, type LayoutCell, type LayoutPreset } from './panels/layoutMath'
export { DrawingSurface, DEFAULT_BRUSH } from './gestures/DrawingSurface'
export { createDrawController, type BrushConfig, type DrawController } from './gestures/drawController'
export { UiStateProvider, useUiState, createUiStateStore, type UiStateStore } from './uiState'
