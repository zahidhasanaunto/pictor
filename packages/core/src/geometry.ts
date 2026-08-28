/**
 * Pure interaction geometry: layer-space transforms, hit-testing and
 * snapping. Everything works in normalized document coordinates so it is
 * renderer-agnostic and unit-testable in Node.
 *
 * UNITS: a layer's "natural size" (from LayerTypeDefinition.measure) is in
 * DOCUMENT-WIDTH units — width 1 spans the document width. The displayed
 * box is natural × transform.scale. Aspect is physical: heightPx =
 * height × docWidth.
 */
import { type EditorRegistry } from './registry'
import { type EditorDocument, type Layer, type Size } from './types'

export interface DocPoint {
  /** 0..1 of document width */
  x: number
  /** 0..1 of document height */
  y: number
}

/** Natural size of a layer in document-width units, via measure or fallback. */
export function layerNaturalSize(
  layer: Layer,
  registry: EditorRegistry | undefined,
  doc: EditorDocument,
): Size {
  const measure = registry?.layerTypes.get(layer.type)?.measure
  if (measure) {
    const m = measure(layer.data, doc)
    if (m.width > 0 && m.height > 0) return m
  }
  return { width: 0.5, height: 0.5 }
}

/** Displayed box of a layer in document pixels (before rotation). */
export function layerBoxPx(layer: Layer, natural: Size, doc: EditorDocument): Size {
  return {
    width: layer.transform.scale * natural.width * doc.size.width,
    height: layer.transform.scale * natural.height * doc.size.width,
  }
}

/**
 * Inverse-transform a document point into layer-local space.
 * Returns coordinates where 0..1 in each axis is inside the layer's box.
 */
export function docPointToLayerLocal(
  point: DocPoint,
  layer: Layer,
  natural: Size,
  doc: EditorDocument,
): { x: number; y: number } {
  const { width, height } = layerBoxPx(layer, natural, doc)
  const anchor = layer.transform.anchor ?? { x: 0.5, y: 0.5 }
  // to document pixels, relative to the anchor position
  let dx = point.x * doc.size.width - layer.transform.x * doc.size.width
  let dy = point.y * doc.size.height - layer.transform.y * doc.size.height
  // un-rotate
  const cos = Math.cos(-layer.transform.rotation)
  const sin = Math.sin(-layer.transform.rotation)
  const rx = dx * cos - dy * sin
  const ry = dx * sin + dy * cos
  // un-flip (flips happen about the anchor)
  dx = layer.transform.flipX ? -rx : rx
  dy = layer.transform.flipY ? -ry : ry
  // to local 0..1 within the box
  if (width === 0 || height === 0) return { x: Infinity, y: Infinity }
  return { x: dx / width + anchor.x, y: dy / height + anchor.y }
}

/** Default hit test: inside the 0..1 layer box. */
export function defaultHitTest(local: { x: number; y: number }): boolean {
  return local.x >= 0 && local.x <= 1 && local.y >= 0 && local.y <= 1
}

/**
 * Top-most hit wins (reverse z-order). Hidden and locked layers are skipped;
 * a layer type may override the box test via LayerTypeDefinition.hitTest.
 */
export function hitTestDocument(
  doc: EditorDocument,
  point: DocPoint,
  registry?: EditorRegistry,
  predicate?: (layer: Layer, index: number) => boolean,
): Layer | undefined {
  for (let i = doc.layers.length - 1; i >= 0; i--) {
    const layer = doc.layers[i]!
    if (layer.hidden || layer.locked || (predicate && !predicate(layer, i))) continue
    const natural = layerNaturalSize(layer, registry, doc)
    const local = docPointToLayerLocal(point, layer, natural, doc)
    const override = registry?.layerTypes.get(layer.type)?.hitTest
    const hit = override ? override(layer.data, local) : defaultHitTest(local)
    if (hit) return layer
  }
  return undefined
}

// ─────────────────────────────────────────────────────────────
// Snapping (ARCHITECTURE: rotation ±0/90/180 within 4°, centre guides)
// ─────────────────────────────────────────────────────────────

/** How near a right angle a rotation must come before it snaps. */
export const ROTATION_SNAP_THRESHOLD = (4 * Math.PI) / 180
/** How near the centre a layer must come before it snaps, in document units. */
export const CENTER_SNAP_THRESHOLD = 0.02

/** A snapped value, and whether it snapped — the flag drives the guide. */
export interface SnapResult {
  value: number
  snapped: boolean
}

/** Snap to the nearest multiple of 90° when within the threshold. */
export function snapRotation(
  rotation: number,
  threshold: number = ROTATION_SNAP_THRESHOLD,
): SnapResult {
  const step = Math.PI / 2
  const nearest = Math.round(rotation / step) * step
  if (Math.abs(rotation - nearest) <= threshold + 1e-9) return { value: nearest, snapped: true }
  return { value: rotation, snapped: false }
}

/** Snap a normalized coordinate to the centre guide at 0.5. */
export function snapCenter(
  value: number,
  threshold: number = CENTER_SNAP_THRESHOLD,
): SnapResult {
  if (Math.abs(value - 0.5) <= threshold + 1e-9) return { value: 0.5, snapped: true }
  return { value, snapped: false }
}
