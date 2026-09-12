/**
 * Pure layout math shared by the renderer, hit-testing and gestures.
 * Everything in here maps NORMALIZED document space (0..1 of doc width /
 * height) to pixels and back.
 */
import { type EditorDocument, type Layer, type Size, type Transform } from '@pictor-sdk/core'

/**
 * Displayed size of a layer in document pixels, before rotation.
 * `natural` is in DOCUMENT-WIDTH units (what the layer type's measure()
 * returns) — MUST agree with core's layerBoxPx, which drives hit-testing,
 * selection chrome and gestures, or layers render at a different size than
 * they respond to touches at.
 */
export function layerPixelSize(natural: Size, transform: Transform, doc: EditorDocument): Size {
  return {
    width: transform.scale * natural.width * doc.size.width,
    height: transform.scale * natural.height * doc.size.width,
  }
}

/** Where a layer lands on the canvas, in document pixels. */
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

/**
 * Resolve a layer's normalized transform into document pixels.
 *
 * The single place normalized geometry becomes pixels, so rendering and
 * hit-testing cannot disagree about where a layer is.
 */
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
