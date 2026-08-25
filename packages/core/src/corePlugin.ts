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
 * `render` here is a placeholder returning null — @pictor/skia supplies the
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
    },
    {
      type: 'draw',
      defaultData: (): DrawLayerData => ({ strokes: [] }),
      render: () => null,
    },
    {
      type: 'sticker',
      defaultData: (): StickerLayerData => ({
        source: null,
        intrinsic: { width: 0, height: 0 },
      }),
      render: () => null,
    },
    {
      type: 'shape',
      defaultData: (): ShapeLayerData => ({ kind: 'rect', fill: '#ffffff' }),
      render: () => null,
    },
  ],
  tools: [
    { id: 'filter', label: 'Filter' },
    { id: 'adjust', label: 'Adjust' },
    { id: 'crop', label: 'Crop', surfaces: ['post'] },
    { id: 'text', label: 'Text' },
    { id: 'draw', label: 'Draw' },
    { id: 'sticker', label: 'Sticker' },
    { id: 'layout', label: 'Layout', surfaces: ['story'] },
  ],
}
