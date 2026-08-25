import {
  type EditorRegistry,
  type Layer,
  type LayerRenderContext,
} from '@pictor/core'
import { type ReactNode } from 'react'
import { type AssetCache } from '../assets'
import { type FontStore } from '../fonts'

/** LayerRenderContext narrowed to React nodes, plus renderer internals. */
export interface SkiaRenderContext extends Omit<LayerRenderContext<unknown, any>, 'layer'> {
  layer: Layer
  registry: EditorRegistry
  assets: AssetCache
  /** Physical px per output unit (1 offscreen; screen density for previews). */
  pixelRatio?: number
  /** Plugin fonts for the Paragraph API (absent in font-less contexts). */
  fonts?: FontStore
}

export type LayerRendererFn = (ctx: SkiaRenderContext) => ReactNode
