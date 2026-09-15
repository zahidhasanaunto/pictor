import { useEditor, useEditorStore } from '@pictor-sdk/core'
import { Canvas } from '@shopify/react-native-skia'
import React, { useEffect, useMemo, useState } from 'react'
import { PixelRatio, View, type LayoutChangeEvent, type StyleProp, type ViewStyle } from 'react-native'
import { forwardAssetErrors } from './assetError'
import { createRenderer, type SkiaRenderer } from './renderer'
import { rendererForStore } from './rendererStore'
import { type PreviewLayerCrop, type PreviewLayerTransform } from './renderDocument'

/** What `<EditorCanvas>` accepts. Children are drawn over the canvas, in its coordinates. */
export interface EditorCanvasProps {
  style?: StyleProp<ViewStyle>
  /**
   * Called when a layer's image source fails to load, with an
   * `AssetLoadError` carrying the failing URI. The layer renders a
   * placeholder; each failed asset is reported once, not once per render.
   */
  onError?: (error: unknown) => void
  /** Overlay content in canvas coordinates (gesture layers etc.). */
  children?: React.ReactNode
  /** @experimental UI-thread transforms shown only in the interactive preview. */
  previewTransforms?: readonly PreviewLayerTransform[]
  /** @experimental UI-thread image crops shown only in the interactive preview. */
  previewCrops?: readonly PreviewLayerCrop[]
  /** @experimental Whether interactive selection chrome is rendered. */
  showSelectionChrome?: boolean
}

/**
 * The fitted canvas's size and its document-to-dp ratio.
 *
 * What gesture surfaces need to turn a touch in dp into a normalized document
 * point. Provided to `<EditorCanvas>`'s **children** — a sibling reads `null`.
 */
export interface CanvasMetrics {
  /** canvas size in dp */
  width: number
  height: number
  /** document → dp ratio (renderDocument's `scale` for the preview) */
  scale: number
}

const MetricsContext = React.createContext<CanvasMetrics | null>(null)

/** Metrics of the fitted preview canvas (for gesture translation in @pictor-sdk/ui). */
export function useCanvasMetrics(): CanvasMetrics | null {
  return React.useContext(MetricsContext)
}

/**
 * The renderer of the surrounding editor. One renderer per editor store, so
 * canvases and panels (filter thumbnails, eyedropper) share its caches —
 * usable anywhere inside <EditorProvider>, no <EditorCanvas/> ancestor needed.
 */
export function useRenderer(): SkiaRenderer {
  return rendererForStore(useEditorStore(), createRenderer)
}

/**
 * The preview surface. Measures its viewport, fits the document (contain),
 * and renders through the SAME renderDocument used for export — the preview
 * differs only by `scale` and `isExport`. Registers itself as the store's
 * exporter so the headless `editor.export()` works.
 */
export function EditorCanvas({
  style,
  onError,
  children,
  previewTransforms,
  previewCrops,
  showSelectionChrome = true,
}: EditorCanvasProps) {
  const store = useEditorStore()
  const { document, selection } = useEditor()
  const [viewport, setViewport] = useState<{ width: number; height: number } | null>(null)
  const [, setAssetTick] = useState(0)

  const renderer = rendererForStore(store, createRenderer)

  useEffect(() => renderer.assets.subscribe(() => setAssetTick((t) => t + 1)), [renderer])
  useEffect(() => renderer.fonts.subscribe(() => setAssetTick((t) => t + 1)), [renderer])

  // Read the handler through a ref so swapping `onError` never tears down the
  // subscription — or, through the renderer dep, the renderer behind it.
  const onErrorRef = React.useRef(onError)
  onErrorRef.current = onError
  useEffect(
    () => forwardAssetErrors(renderer.assets, () => onErrorRef.current),
    [renderer],
  )

  useEffect(() => {
    store.setExporter((doc, spec) => renderer.exportDocument(doc, spec))
    return () => store.setExporter(null)
  }, [store, renderer])

  const onLayout = (e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout
    setViewport({ width, height })
  }

  const metrics: CanvasMetrics | null = useMemo(() => {
    if (!viewport || viewport.width === 0 || viewport.height === 0) return null
    const scale = Math.min(
      viewport.width / document.size.width,
      viewport.height / document.size.height,
    )
    return {
      width: document.size.width * scale,
      height: document.size.height * scale,
      scale,
    }
  }, [viewport, document.size.width, document.size.height])

  return (
    <View style={[{ alignItems: 'center', justifyContent: 'center' }, style]} onLayout={onLayout}>
      {metrics ? (
        <MetricsContext.Provider value={metrics}>
          <View style={{ width: metrics.width, height: metrics.height }}>
            <Canvas style={{ width: metrics.width, height: metrics.height }}>
              {renderer.renderDocument(document, {
                scale: metrics.scale,
                pixelRatio: PixelRatio.get(),
                isExport: false,
                selection,
                showSelectionChrome,
                previewTransforms,
                previewCrops,
              })}
            </Canvas>
            {children}
          </View>
        </MetricsContext.Provider>
      ) : null}
    </View>
  )
}
