export { EditorCanvas, useCanvasMetrics, useRenderer, type CanvasMetrics, type EditorCanvasProps } from './EditorCanvas'
export {
  createRenderer,
  UnresolvedAssetsError,
  type CreateRendererOptions,
  type SkiaRenderer,
} from './renderer'
export {
  createSkiaAnimatedDecoder,
  releaseDecodedAnimatedImage,
  type AnimatedDecodeResult,
  type AnimatedImageFactoryLike,
  type DecodedAnimatedImage,
  type NativeAnimatedImage,
  type SkiaAnimatedDecoder,
} from './animatedImage'
export {
  renderDocumentNode,
  registerBuiltinRenderer,
  type PreviewLayerCrop,
  type PreviewLayerTransform,
  type RenderOptions,
} from './renderDocument'
/*
  The crop arithmetic, exported because a host has to run it on the UI thread.

  A live crop preview is driven from a worklet, so the transform it draws has
  to be computed there — and if the host computed it itself there would be two
  implementations of the same geometry, which is the thing the single render
  path exists to prevent. These are the renderer's own functions, marked
  `'worklet'`, so the preview and the committed picture are the same arithmetic.
*/
export {
  croppedBoxHeight,
  imageSourceTransform,
  sameCrop,
  type SourceCrop,
  type SourceTransform,
} from './math/cropSource'
/*
  The rule that decides when a live crop stops applying.

  Exported because a host has to reason about it — when a gesture's override is
  released, and why — and because the renderer's own preview path is the only
  place it runs. A host that wants to test its claims against the real rule
  rather than a description of it needs the rule.
*/
export {
  createCropPreviewState,
  type CropPreviewClaim,
  type CropPreviewPhase,
  type CropPreviewPlacement,
  type CropPreviewState,
  type CropPreviewVerdict,
} from './cropPreviewState'
export {
  createAssetCache,
  sourceToUri,
  type AssetCache,
  type AssetCacheOptions,
} from './assets'
export {
  storyDocumentToVideoProject,
  type StoryStaticRun,
  type StoryVideoConversion,
  type StoryVideoConversionOptions,
} from './storyVideo'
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
