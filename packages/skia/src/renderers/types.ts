import {
  type EditorRegistry,
  type Layer,
  type LayerRenderContext,
} from '@pictor-sdk/core'
import { type ReactNode } from 'react'
import { type AssetCache } from '../assets'
import { type FontStore } from '../fonts'
import { type TextMeasureStore } from '../textMeasureStore'

/** LayerRenderContext narrowed to React nodes, plus renderer internals. */
export interface SkiaRenderContext extends Omit<LayerRenderContext<unknown, any>, 'layer'> {
  layer: Layer
  registry: EditorRegistry
  assets: AssetCache
  /** Physical pixels per canvas coordinate; offscreen rendering uses 1. */
  pixelRatio?: number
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
