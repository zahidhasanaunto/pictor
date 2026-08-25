import {
  type EditorRegistry,
  type Layer,
  type LayerRenderContext,
} from '@pictor/core'
import { type ReactNode } from 'react'
import { type AssetCache } from '../assets'

/** LayerRenderContext narrowed to React nodes, plus renderer internals. */
export interface SkiaRenderContext extends Omit<LayerRenderContext<unknown, any>, 'layer'> {
  layer: Layer
  registry: EditorRegistry
  assets: AssetCache
}

export type LayerRendererFn = (ctx: SkiaRenderContext) => ReactNode
