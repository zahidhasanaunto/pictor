import { useEditor, useEditorStore } from '@pictor/core'
import { Canvas } from '@shopify/react-native-skia'
import React, { useEffect, useMemo, useState } from 'react'
import { View, type LayoutChangeEvent, type StyleProp, type ViewStyle } from 'react-native'
import { createRenderer, type SkiaRenderer } from './renderer'

export interface EditorCanvasProps {
  style?: StyleProp<ViewStyle>
  /** Called when an asset fails to load (layer renders a placeholder). */
  onError?: (error: unknown) => void
  /** Overlay content in canvas coordinates (gesture layers etc.). */
  children?: React.ReactNode
}

export interface CanvasMetrics {
  /** canvas size in dp */
  width: number
  height: number
  /** document → dp ratio (renderDocument's `scale` for the preview) */
  scale: number
}

const MetricsContext = React.createContext<CanvasMetrics | null>(null)
const RendererContext = React.createContext<SkiaRenderer | null>(null)

/** Metrics of the fitted preview canvas (for gesture translation in @pictor/ui). */
export function useCanvasMetrics(): CanvasMetrics | null {
  return React.useContext(MetricsContext)
}

/** The renderer owned by the nearest <EditorCanvas/> (thumbnails share its caches). */
export function useRenderer(): SkiaRenderer {
  const renderer = React.useContext(RendererContext)
  if (!renderer) throw new Error('useRenderer must be used inside <EditorCanvas>')
  return renderer
}

/**
 * The preview surface. Measures its viewport, fits the document (contain),
 * and renders through the SAME renderDocument used for export — the preview
 * differs only by `scale` and `isExport`. Registers itself as the store's
 * exporter so the headless `editor.export()` works.
 */
export function EditorCanvas({ style, onError: _onError, children }: EditorCanvasProps) {
  const store = useEditorStore()
  const { document, selection } = useEditor()
  const [viewport, setViewport] = useState<{ width: number; height: number } | null>(null)
  const [, setAssetTick] = useState(0)

  const renderer = useMemo(() => createRenderer(store.registry), [store])

  useEffect(() => renderer.assets.subscribe(() => setAssetTick((t) => t + 1)), [renderer])
  useEffect(() => renderer.fonts.subscribe(() => setAssetTick((t) => t + 1)), [renderer])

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
    <RendererContext.Provider value={renderer}>
      <View style={[{ alignItems: 'center', justifyContent: 'center' }, style]} onLayout={onLayout}>
        {metrics ? (
          <MetricsContext.Provider value={metrics}>
            <View style={{ width: metrics.width, height: metrics.height }}>
              <Canvas style={{ width: metrics.width, height: metrics.height }}>
                {renderer.renderDocument(document, {
                  scale: metrics.scale,
                  isExport: false,
                  selection,
                })}
              </Canvas>
              {children}
            </View>
          </MetricsContext.Provider>
        ) : null}
      </View>
    </RendererContext.Provider>
  )
}
