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
// The colour-matrix stage, the LUT texel maths, the SkSL sources and the
// per-pass gates are deliberately NOT exported. They describe *how* a stage
// computes rather than what the library offers, and a consumer who needs the
// effect has `buildColorPipelineFilter`. Their unit tests import them by path.
export { resolveExportSize, type ResolvedExportSize } from './math/exportSize'
export { layerPixelSize, placeLayer, type LayerPlacement } from './math/layout'
export { renderSelectionChrome } from './selection'
export { renderTextLayer } from './renderers/TextLayer'
export { fontFamiliesFor } from './renderers/textMetrics'
export { renderDrawLayer } from './renderers/DrawLayer'
export { renderStickerLayer } from './renderers/StickerLayer'
export { createFontStore as createLegacyFontStore, type FontStore as LegacyFontStore } from './fonts'

export {
  SYSTEM_FACE,
  createFontStore,
  createSkiaFontStore,
  fontIdentityMismatch,
  type FontFaceRecord,
  type FontResource,
  type FontStatus,
  type FontStore,
  type FontStoreOptions,
} from './fontStore'
export {
  createTextMeasureStore,
  preferMeasuredSize,
  type TextMeasureStore,
} from './textMeasureStore'
export { samplePixelColor } from './eyedropper'
export { analyzeLux, imageStatistics, LUX_SAMPLE_SIZE } from './luxAnalysis'
export { useLuxAnalysis } from './useLuxAnalysis'

export {
  buildTextParagraph,
  layoutTextParagraph,
  textFillBoxes,
  type TextFillBox,
  type TextParagraphLayout,
} from './renderers/paragraph'

export { textMetricsFor, type TextMetrics } from './renderers/textMetrics'
