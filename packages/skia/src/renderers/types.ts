import {
  type EditorRegistry,
  type Layer,
  type LayerRenderContext,
} from '@pictor-sdk/core'
import { type ReactNode } from 'react'
import { type AssetCache } from '../assets'
import { type SourceTransform } from '../math/cropSource'
import { type FontStore } from '../fonts'
import { type TextMeasureStore } from '../textMeasureStore'

/** LayerRenderContext narrowed to React nodes, plus renderer internals. */
export interface SkiaRenderContext extends Omit<LayerRenderContext<unknown, any>, 'layer'> {
  layer: Layer
  registry: EditorRegistry
  assets: AssetCache
  /** Physical pixels per canvas coordinate; offscreen rendering uses 1. */
  pixelRatio?: number
  /**
   * A live crop to draw instead of the committed one, for this layer.
   *
   * Already reconciled and already excluded from export by the time a renderer
   * sees it — see `previewCropFor`. May be a Reanimated shared value, which
   * Skia accepts structurally, so a renderer must pass it through rather than
   * read it.
   */
  previewCrop?: SourceTransform[]
  /** Plugin fonts for the Paragraph API (absent in font-less contexts). */
  fonts?: FontStore
  /**
   * Where the text renderer publishes the natural size it measured, so hit
   * testing can use the drawn box rather than core's estimate. Absent for
   * export, which has no interaction to hit-test.
   */
  textMeasures?: TextMeasureStore
}

export type LayerRendererFn = (ctx: SkiaRenderContext) => ReactNode
