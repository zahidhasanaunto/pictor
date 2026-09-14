import {
  type EditorDocument,
  type EditorRegistry,
  type Layer,
} from '@pictor-sdk/core'
import { Group, LinearGradient, Rect, vec } from '@shopify/react-native-skia'
import React from 'react'
import { type AssetCache } from './assets'
import { previewTransformFor, selectionForChrome } from './math/preview'
import { type TextMeasureStore } from './textMeasureStore'
import { renderMediaBackdrop } from './renderers/mediaBackdrop'
import { type FontStore } from './fonts'
import { renderDrawLayer } from './renderers/DrawLayer'
import { renderImageLayer } from './renderers/ImageLayer'
import { renderPlaceholderLayer } from './renderers/Placeholder'
import { renderShapeLayer } from './renderers/ShapeLayer'
import { renderStickerLayer } from './renderers/StickerLayer'
import { renderTextLayer } from './renderers/TextLayer'
import { toSkiaBlendMode } from './renderers/blend'
import { type LayerRendererFn, type SkiaRenderContext } from './renderers/types'
import { renderSelectionChrome } from './selection'

/**
 * A transform applied to one layer in the interactive preview only.
 *
 * How a gesture moves a layer at 60fps without touching the document: the
 * transform is a Reanimated shared value living on the UI thread, and the
 * document is written once on release.
 *
 * @experimental
 */
export interface PreviewLayerTransform {
  layerId: string
  /** Skia accepts Reanimated shared values structurally without a dependency. */
  transform: React.ComponentProps<typeof Group>['transform']
}

/**
 * The only two things that differ between preview and export.
 *
 * `scale` is the document-to-output pixel ratio; `isExport` suppresses editing
 * chrome. Everything else is identical, which is what makes the two agree.
 */
export interface RenderOptions {
  /** document → output pixel ratio. THE only thing that differs preview↔export. */
  scale: number
  /** Physical pixels per output coordinate: use device density for an on-screen Canvas; default 1 for offscreen images. */
  pixelRatio?: number
  isExport: boolean
  time?: number
  selection?: string[]
  /**
   * Whether selection chrome may be drawn at all. Defaults to true; a profile
   * with `interaction.layers.selectionChrome: false` passes false.
   */
  showSelectionChrome?: boolean
  /** Preview-only transient transforms; ignored for export. */
  previewTransforms?: readonly PreviewLayerTransform[]
}

/**
 * Built-in renderers for the core layer types. corePlugin's definitions are
 * render-free (core imports no Skia — invariant 5); this map supplies their
 * actual drawing. Custom plugin layer types bring their own `render`.
 */
const builtinRenderers: Record<string, LayerRendererFn> = {
  image: renderImageLayer,
  shape: renderShapeLayer,
  text: renderTextLayer,
  draw: renderDrawLayer,
  sticker: renderStickerLayer,
}

/**
 * Extension point used by later phases (text/draw/sticker in Phase 6).
 * @experimental
 */
export function registerBuiltinRenderer(type: string, fn: LayerRendererFn): void {
  builtinRenderers[type] = fn
}

function isLayerVisible(layer: Layer, time: number | undefined): boolean {
  if (layer.hidden) return false
  if (layer.time && time !== undefined) {
    return time >= layer.time.start && time <= layer.time.end
  }
  return true
}

function renderBackground(doc: EditorDocument): React.ReactNode {
  const bg = doc.background
  if (bg.kind === 'transparent') return null
  if (bg.kind === 'color') {
    return <Rect x={0} y={0} width={doc.size.width} height={doc.size.height} color={bg.color} />
  }
  // gradient angle: 0 = left→right, measured clockwise
  const cx = doc.size.width / 2
  const cy = doc.size.height / 2
  const r = Math.hypot(cx, cy)
  const dx = Math.cos(bg.angle) * r
  const dy = Math.sin(bg.angle) * r
  return (
    <Rect x={0} y={0} width={doc.size.width} height={doc.size.height}>
      <LinearGradient start={vec(cx - dx, cy - dy)} end={vec(cx + dx, cy + dy)} colors={bg.colors} />
    </Rect>
  )
}

/**
 * THE single render path (invariant 1). Preview and export both come through
 * here; only `scale` and `isExport` may differ.
 */
export function renderDocumentNode(
  doc: EditorDocument,
  opts: RenderOptions,
  registry: EditorRegistry,
  assets: AssetCache,
  fonts?: FontStore,
  textMeasures?: TextMeasureStore,
): React.ReactNode {
  const children: React.ReactNode[] = []
  for (const layer of doc.layers) {
    if (!isLayerVisible(layer, opts.time)) continue
    const ctx: SkiaRenderContext = {
      layer,
      document: doc,
      scale: opts.scale,
      pixelRatio: opts.pixelRatio ?? 1,
      isExport: opts.isExport,
      time: opts.time,
      resolveAsset: (source) => assets.resolve(source),
      registry,
      assets,
      fonts,
      // export has no interaction to hit-test, so it publishes nothing
      textMeasures: opts.isExport ? undefined : textMeasures,
    }
    const builtin = builtinRenderers[layer.type]
    const def = registry.layerTypes.get(layer.type)
    let node: React.ReactNode
    if (builtin) {
      node = builtin(ctx)
    } else if (def && def.render) {
      const rendered = def.render(ctx)
      // corePlugin placeholders return null for types this build doesn't draw yet
      node = (rendered as React.ReactNode) ?? renderPlaceholderLayer(ctx)
    } else {
      node = renderPlaceholderLayer(ctx)
    }
    const preview = previewTransformFor(opts.previewTransforms, layer.id, opts.isExport)
    const rendered = (
      <Group opacity={layer.opacity} blendMode={toSkiaBlendMode(layer.blendMode)}>
        {node}
      </Group>
    )
    children.push(
      preview ? <Group key={layer.id} transform={preview.transform}>{rendered}</Group> : <Group key={layer.id}>{rendered}</Group>,
    )
  }

  // Drop measurements for layers that are no longer in the document, so a
  // cancelled draft cannot leave an entry behind for the renderer's lifetime.
  if (!opts.isExport) textMeasures?.retain(doc.layers.map((layer) => layer.id))

  const chromeSelection = selectionForChrome(
    opts.selection,
    opts.showSelectionChrome !== false,
    opts.isExport,
  )

  return (
    <Group transform={[{ scale: opts.scale }]}>
      <Group
        clip={{ x: 0, y: 0, width: doc.size.width, height: doc.size.height }}
      >
        {renderBackground(doc)}
        {renderMediaBackdrop(doc, registry, assets)}
        {children}
      </Group>
      {/* never on export (invariant 1), and never when the profile opts out */}
      {chromeSelection
        ? renderSelectionChrome(doc, [...chromeSelection], registry, assets, opts.scale, textMeasures)
        : null}
    </Group>
  )
}
