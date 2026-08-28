export { EditorCanvas, useCanvasMetrics, useRenderer, type CanvasMetrics, type EditorCanvasProps } from './EditorCanvas'
export { createRenderer, UnresolvedAssetsError, type SkiaRenderer } from './renderer'
export {
  renderDocumentNode,
  registerBuiltinRenderer,
  type PreviewLayerTransform,
  type RenderOptions,
} from './renderDocument'
export { createAssetCache, sourceToUri, type AssetCache } from './assets'
// Only the error type is public: consumers need it to identify an asset
// failure in `onError`. The store, the onError forwarder and the export
// preloader are internal plumbing and test seams — keeping them unexported
// leaves them free to change without a breaking release.
export { AssetLoadError } from './assetError'
export { useResolvedImageSize } from './useResolvedImageSize'
export { preferResolvedSize } from './math/imageSize'
export { buildColorPipelineFilter, pipelinePaint, type LutInput, type PipelineOptions } from './pipeline'
export {
  IDENTITY_MATRIX,
  applyColorMatrix,
  brightnessMatrix,
  composeAdjustmentMatrix,
  contrastMatrix,
  exposureMatrix,
  fadeMatrix,
  multiplyColorMatrices,
  saturationMatrix,
  tintMatrix,
  warmthMatrix,
  type ColorMatrix,
} from './math/colorMatrix'
export { lutLayout, lutShaderSource, lutTexel, type LutLayout } from './math/lut'
export { resolveExportSize, type ResolvedExportSize } from './math/exportSize'
export { layerPixelSize, placeLayer, type LayerPlacement } from './math/layout'
export { renderSelectionChrome } from './selection'
export { EFFECTS_SHADER_SOURCE, needsEffectsPass } from './shaders/effects'
export { CONVOLUTION_SHADER_SOURCE, needsConvolutionPass } from './shaders/convolution'
export { renderTextLayer } from './renderers/TextLayer'
export {
  fontFamiliesFor,
  hasVisibleText,
  textMetricsFor,
  type TextMetrics,
} from './renderers/textMetrics'
export { renderDrawLayer } from './renderers/DrawLayer'
export { renderStickerLayer } from './renderers/StickerLayer'
export { perLineBoxes, clampFillRadius, type FillLine } from './renderers/textFill'
export { createFontStore, type FontStore } from './fonts'
export {
  createTextMeasureStore,
  preferMeasuredSize,
  type TextMeasureStore,
} from './textMeasureStore'
export { samplePixelColor } from './eyedropper'
export { analyzeLux, imageStatistics, LUX_SAMPLE_SIZE } from './luxAnalysis'
export { luminanceHistogram, LUX_HISTOGRAM_BUCKETS } from './math/histogram'
export { useLuxAnalysis } from './useLuxAnalysis'
export { TILT_SHIFT_SHADER_SOURCE } from './shaders/tiltShift'
