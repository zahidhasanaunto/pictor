import { distanceToStroke } from './strokes'
import { estimateTextSize } from './textMeasure'
import {
  type DrawLayerData,
  type EditorPlugin,
  type ImageLayerData,
  type ShapeLayerData,
  type StickerLayerData,
  type TextLayerData,
} from './types'

/**
 * The five built-in layer types and built-in tool ids, registered through the
 * same plugin API third parties use. Core is render-free (invariant 5), so
 * `render` here is a placeholder returning null — @pictor-sdk/skia supplies the
 * actual renderers for these types (custom plugin types bring their own).
 */
export const corePlugin: EditorPlugin = {
  id: 'pictor.core',
  layerTypes: [
    {
      type: 'image',
      defaultData: (): ImageLayerData => ({
        source: null,
        intrinsic: { width: 0, height: 0 },
        color: { adjustments: {} },
      }),
      render: () => null,
      // Natural size in DOCUMENT-WIDTH units: at scale 1 the (cropped) image
      // spans the document width; height keeps the physical aspect.
      measure: (data: ImageLayerData) => {
        const width = data.crop ? data.intrinsic.width * data.crop.width : data.intrinsic.width
        const height = data.crop ? data.intrinsic.height * data.crop.height : data.intrinsic.height
        if (width === 0 || height === 0) return { width: 1, height: 1 }
        return { width: 1, height: height / width }
      },
    },
    {
      type: 'text',
      defaultData: (): TextLayerData => ({
        spans: [{ text: '', fontFamily: 'System', fontSize: 0.06, color: '#ffffff' }],
        align: 'center',
        maxWidth: 0.9,
      }),
      render: () => null,
      // renderer-free estimate; the Skia renderer measures exactly
      measure: (data: TextLayerData) => {
        const { width, height } = estimateTextSize(data)
        return { width, height }
      },
    },
    {
      type: 'draw',
      defaultData: (): DrawLayerData => ({ strokes: [] }),
      render: () => null,
      // a draw layer spans the whole document
      measure: (_data: DrawLayerData, doc) => ({
        width: 1,
        height: doc.size.height / doc.size.width,
      }),
      // per-stroke distance test instead of the bounding box
      hitTest: (data: DrawLayerData, local) => {
        for (const stroke of data.strokes) {
          if (stroke.brush === 'eraser') continue
          const tolerance = Math.max(stroke.width * 0.75, 0.015)
          if (distanceToStroke(stroke.points, local) <= tolerance) return true
        }
        return false
      },
    },
    {
      type: 'sticker',
      defaultData: (): StickerLayerData => ({
        source: null,
        intrinsic: { width: 0, height: 0 },
      }),
      render: () => null,
      measure: (data: StickerLayerData) => {
        if (data.intrinsic.width === 0 || data.intrinsic.height === 0) {
          return { width: 0.3, height: 0.3 }
        }
        // stickers default to a third of the document width
        return { width: 0.3, height: (0.3 * data.intrinsic.height) / data.intrinsic.width }
      },
    },
    {
      type: 'shape',
      defaultData: (): ShapeLayerData => ({ kind: 'rect', fill: '#ffffff' }),
      render: () => null,
      // shapes have no intrinsic aspect: a document-width square at scale 1
      // (must match the Skia shape renderer's natural size)
      measure: () => ({ width: 1, height: 1 }),
    },
  ],
  tools: [
    { id: 'media', label: 'Media', surfaces: ['story'] },
    { id: 'addPhoto', label: 'Add photo', surfaces: ['story'] },
    { id: 'filter', label: 'Filter' },
    { id: 'adjust', label: 'Adjust' },
    { id: 'color', label: 'Color' },
    { id: 'tilt', label: 'Tilt Shift' },
    { id: 'perspective', label: 'Perspective', surfaces: ['post'] },
    { id: 'lux', label: 'Lux' },
    { id: 'crop', label: 'Crop', surfaces: ['post'] },
    { id: 'text', label: 'Text' },
    { id: 'draw', label: 'Draw' },
    { id: 'sticker', label: 'Sticker' },
    { id: 'layout', label: 'Layout', surfaces: ['story'] },
    { id: 'layers', label: 'Layers', surfaces: ['story'] },
  ],
}
