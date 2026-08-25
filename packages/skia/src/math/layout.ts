/**
 * Pure layout math shared by the renderer, hit-testing and gestures.
 * Everything in here maps NORMALIZED document space (0..1 of doc width /
 * height) to pixels and back.
 */
import { type EditorDocument, type Layer, type Size, type Transform } from '@pictor/core'

/** Displayed size of a layer in document pixels, before rotation. */
export function layerPixelSize(natural: Size, transform: Transform, doc: EditorDocument): Size {
  // scale 1 = layer's natural width spans the document width
  const aspect = natural.width === 0 ? 1 : natural.height / natural.width
  const width = transform.scale * doc.size.width
  return { width, height: width * aspect }
}

export interface LayerPlacement {
  /** anchor position in document pixels */
  cx: number
  cy: number
  width: number
  height: number
  rotation: number
  flipX: boolean
  flipY: boolean
  /** anchor point within the layer, 0..1 */
  ax: number
  ay: number
}

export function placeLayer(layer: Layer, natural: Size, doc: EditorDocument): LayerPlacement {
  const { width, height } = layerPixelSize(natural, layer.transform, doc)
  const anchor = layer.transform.anchor ?? { x: 0.5, y: 0.5 }
  return {
    cx: layer.transform.x * doc.size.width,
    cy: layer.transform.y * doc.size.height,
    width,
    height,
    rotation: layer.transform.rotation,
    flipX: layer.transform.flipX ?? false,
    flipY: layer.transform.flipY ?? false,
    ax: anchor.x,
    ay: anchor.y,
  }
}
