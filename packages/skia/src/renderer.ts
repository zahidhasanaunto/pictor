import {
  type EditorDocument,
  type EditorRegistry,
  type ExportSpec,
  type ImageLayerData,
  type Layer,
  type LutRef,
  type Renderer,
  type StickerLayerData,
} from '@pictor-sdk/core'
import { ImageFormat, type SkImage } from '@shopify/react-native-skia'
import { createElement, type ReactNode } from 'react'
import { createAssetCache, type AssetCache } from './assets'
import type { SkiaAnimatedDecoder } from './animatedImage'
import { createFontStore, type FontStore } from './fonts'
import { createTextMeasurePublisher, type TextMeasureStore } from './textMeasureStore'
import { CommitTextMeasurements } from './CommitTextMeasurements'
import { resolveExportSize } from './math/exportSize'
import { findUnresolvedLayers } from './preload'
import { renderDocumentNode, type RenderOptions } from './renderDocument'
import { createCropPreviewState } from './cropPreviewState'
import { drawOwnedImage } from './ownedImage'

/**
 * The Skia renderer: draws documents, and owns the caches drawing needs.
 *
 * One per editor store, so a canvas, the filter thumbnails and the exporter all
 * share the same decoded images and loaded typefaces rather than each holding
 * their own copy.
 */
export interface SkiaRenderer extends Renderer<ReactNode> {
  /** Draw the shared scene, optionally specifying on-screen physical pixel density. */
  renderDocument(doc: EditorDocument, options: RenderOptions): ReactNode
  readonly registry: EditorRegistry
  readonly assets: AssetCache
  readonly fonts: FontStore
  /** Natural sizes measured while drawing text, for hit-testing. */
  readonly textMeasures: TextMeasureStore
  /** Render through the same scene to a CPU-owned image; caller must dispose it. Output size is doc.size * options.scale. */
  renderDocumentImage(doc: EditorDocument, options: RenderOptions): Promise<SkImage>
  /** SkImage variant of renderThumbnail, for feeding <Image> directly. */
  renderThumbnailImage(
    doc: EditorDocument,
    lut: LutRef | undefined,
    size: number,
  ): Promise<SkImage>
}

/**
 * An export was asked for while a layer's image had not decoded.
 *
 * Thrown rather than exporting a placeholder: a silently incomplete export is
 * worse than a failed one, because it looks like a finished picture. The
 * failing layer ids are carried so a host can say which.
 */
export class UnresolvedAssetsError extends Error {
  constructor(public readonly layerIds: string[]) {
    super(`export failed: unresolved assets on layer(s) ${layerIds.join(', ')}`)
  }
}

function layerAssetSources(layer: Layer, registry: EditorRegistry): unknown[] {
  const sources: unknown[] = []
  if (layer.type === 'image') {
    const data = layer.data as ImageLayerData
    if (data.source != null) sources.push(data.source)
    if (data.color.lut) {
      const def = registry.luts.find((l) => l.id === data.color.lut!.id)
      if (def) sources.push(def.source)
    }
  } else if (layer.type === 'sticker') {
    const data = layer.data as StickerLayerData
    if (data.source != null) sources.push(data.source)
  }
  return sources
}

const formatMap = { jpeg: ImageFormat.JPEG, png: ImageFormat.PNG, webp: ImageFormat.WEBP } as const

/** Options for {@link createRenderer}. @experimental */
export interface CreateRendererOptions {
  /** Decoder for animated GIF sources. Omit when the host has no animation. */
  animatedDecoder?: SkiaAnimatedDecoder
}

/**
 * Build a renderer for a registry.
 *
 * Prefer `useRenderer()` inside an editor, which returns the shared one; call
 * this directly only when rendering outside a React tree.
 */
export function createRenderer(
  registry: EditorRegistry,
  options: CreateRendererOptions = {},
): SkiaRenderer {
  const assets = createAssetCache({ animatedDecoder: options.animatedDecoder })
  const fonts = createFontStore()
  fonts.ensure(registry)
  const measurementPublisher = createTextMeasurePublisher()
  const textMeasures = measurementPublisher.store
  /*
    Which live crops are still alive, for this renderer's preview only.

    Never handed to the export path below, so an override cannot reach exported
    pixels even if a caller puts one in `opts`.
  */
  const cropPreviews = createCropPreviewState()
  const thumbnailBytes = new Map<string, Promise<Uint8Array>>()
  const thumbnailImages = new Map<string, Promise<SkImage>>()

  function renderDocument(doc: EditorDocument, opts: RenderOptions): ReactNode {
    if (opts.isExport) return renderDocumentNode(doc, opts, registry, assets, fonts)
    const frame = measurementPublisher.begin()
    const node = renderDocumentNode(doc, opts, registry, assets, fonts, frame.store, cropPreviews)
    return createElement(CommitTextMeasurements, { commit: frame.commit, children: node })
  }

  /** Preload every asset a document needs; rejects listing offending layers. */
  async function preloadAssets(doc: EditorDocument): Promise<void> {
    const failures = await findUnresolvedLayers(
      doc.layers.map((layer) => ({
        id: layer.id,
        sources: layerAssetSources(layer, registry),
      })),
      (source) => assets.ensure(source),
    )
    /*
      An animated sticker needs its frames, not just a first-frame still.

      A build without an animated decoder fails the export naming the layer;
      it must never quietly export the placeholder or the first frame.
    */
    const animatedFailures: string[] = []
    for (const layer of doc.layers) {
      if (layer.type !== 'sticker') continue
      const data = layer.data as StickerLayerData
      if (data.animated !== true) continue
      if (!assets.ensureAnimation) {
        animatedFailures.push(layer.id)
        continue
      }
      try {
        await assets.ensureAnimation(data.source)
      } catch {
        animatedFailures.push(layer.id)
      }
    }
    if (failures.length > 0 || animatedFailures.length > 0) {
      throw new UnresolvedAssetsError([...failures, ...animatedFailures])
    }
  }

  async function exportDocument(doc: EditorDocument, spec: ExportSpec): Promise<Uint8Array> {
    await preloadAssets(doc)
    const { width, height, scale } = resolveExportSize(doc.size, spec)
    // Never snapshot the on-screen view: offscreen surface, same render path.
    const element = renderDocument(doc, { scale, isExport: true })
    const image = await drawOwnedImage(element as never, { width, height })
    if (!image) throw new Error('offscreen export surface failed')
    const quality = Math.round((spec.quality ?? 0.92) * 100)
    try {
      return image.encodeToBytes(formatMap[spec.format], quality)
    } finally {
      image.dispose()
    }
  }

  async function renderDocumentImage(doc: EditorDocument, options: RenderOptions): Promise<SkImage> {
    if (!Number.isFinite(options.scale) || options.scale <= 0) throw new RangeError('Render scale must be finite and positive')
    await preloadAssets(doc)
    // Offscreen output coordinates are pixels, never device-independent units.
    return drawOwnedImage(renderDocument(doc, { ...options, pixelRatio: 1 }) as never, {
      width: Math.max(1, Math.round(doc.size.width * options.scale)),
      height: Math.max(1, Math.round(doc.size.height * options.scale)),
    })
  }

  /** Base image layer of the doc = the bottom-most image layer. */
  function baseImageLayer(doc: EditorDocument): Layer | undefined {
    return doc.layers.find((l) => l.type === 'image')
  }

  function thumbKey(doc: EditorDocument, lut: LutRef | undefined, size: number): string {
    const base = baseImageLayer(doc)
    const data = base?.data as ImageLayerData | undefined
    // keyed by source + crop/straighten (invalidate on crop change only) + lut
    const cropKey = data?.crop
      ? `${data.crop.x},${data.crop.y},${data.crop.width},${data.crop.height},${data.straighten ?? 0}`
      : 'full'
    const sourceKey = data?.source != null ? assets.keyFor(data.source) : 'none'
    return `${sourceKey}|${cropKey}|${lut ? `${lut.id}@${lut.intensity}` : 'original'}|${size}`
  }

  async function makeThumbnailImage(
    doc: EditorDocument,
    lut: LutRef | undefined,
    size: number,
  ): Promise<SkImage> {
    const base = baseImageLayer(doc)
    if (!base) throw new Error('renderThumbnail: document has no image layer')
    const data = base.data as ImageLayerData
    await assets.ensure(data.source)
    if (lut) {
      const def = registry.luts.find((l) => l.id === lut.id)
      if (def) await assets.ensure(def.source)
    }
    // derived doc: base image only, requested LUT, no other layers — rendered
    // through the SAME renderDocument path at thumbnail scale.
    const thumbDoc: EditorDocument = {
      ...doc,
      layers: [
        {
          ...base,
          data: { ...data, color: { adjustments: {}, ...(lut ? { lut } : {}) } } satisfies ImageLayerData,
        },
      ],
    }
    const scale = size / Math.max(doc.size.width, doc.size.height)
    const element = renderDocument(thumbDoc, { scale, isExport: true })
    const image = await drawOwnedImage(element as never, {
      width: Math.max(1, Math.round(doc.size.width * scale)),
      height: Math.max(1, Math.round(doc.size.height * scale)),
    })
    if (!image) throw new Error('thumbnail surface failed')
    return image
  }

  function renderThumbnailImage(
    doc: EditorDocument,
    lut: LutRef | undefined,
    size: number,
  ): Promise<SkImage> {
    const key = thumbKey(doc, lut, size)
    let hit = thumbnailImages.get(key)
    if (!hit) {
      hit = makeThumbnailImage(doc, lut, size).catch((err) => {
        thumbnailImages.delete(key)
        throw err
      })
      thumbnailImages.set(key, hit)
    }
    return hit
  }

  function renderThumbnail(
    doc: EditorDocument,
    lut: LutRef | undefined,
    size: number,
  ): Promise<Uint8Array> {
    const key = thumbKey(doc, lut, size)
    let hit = thumbnailBytes.get(key)
    if (!hit) {
      hit = renderThumbnailImage(doc, lut, size)
        .then((image) => image.encodeToBytes(ImageFormat.PNG, 100))
        .catch((err) => {
          thumbnailBytes.delete(key)
          throw err
        })
      thumbnailBytes.set(key, hit)
    }
    return hit
  }

  return {
    registry,
    assets,
    fonts,
    textMeasures,
    renderDocument,
    renderDocumentImage,
    exportDocument,
    renderThumbnail,
    renderThumbnailImage,
  }
}
