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
export { defaultTheme, mergeTheme, useTheme, ThemeContext, type EditorTheme, type PartialTheme } from './theme'
export { EditorGestures, type EditorGesturesProps } from './gestures/EditorGestures'
export {
  createGestureController,
  type GestureController,
  type GestureControllerOptions,
  type GestureMetrics,
  type GestureSnapEvent,
} from './gestures/controller'
// Convenience re-exports so consumers of the default UI need one import
export { POST_PROFILE, STORY_PROFILE } from '@pictor/core'
