import { type Rect, type Size, type Transform } from '@pictor-sdk/core'
import { centeredCropForAspect } from './cropMath'

/** The bundled multi-photo arrangements, by cell count and split direction. */
export type LayoutPreset = '1' | '2v' | '2h' | '3v' | '4grid' | '6grid'

/** One slot in a layout: where its photo sits, in normalized document units. */
export interface LayoutCell {
  /** centre + scale in normalized document units */
  x: number
  y: number
  /** width of the cell as a fraction of document width */
  scale: number
}

/**
 * Story layout grids: cell centres and scales for placing the first N image
 * layers. Pure — unit tested. Cells are defined as document fractions so any
 * canvas size works.
 */
export function layoutCells(preset: LayoutPreset, _doc: Size): LayoutCell[] {
  return layoutCellBounds(preset).map((cell) => ({
    x: (cell.x / cell.width + 0.5) * cell.width,
    y: (cell.y / cell.height + 0.5) * cell.height,
    scale: cell.width,
  }))
}

/**
 * Axis-aligned cell rectangles, row-major, normalized to document width/height.
 * x/y are TOP-LEFT coordinates, unlike the centres in legacy LayoutCell.
 * Returns fresh rectangles; no document aspect ratio is assumed.
 */
export function layoutCellBounds(preset: LayoutPreset): Rect[] {
  const dimensions: Record<LayoutPreset, readonly [number, number]> = {
    '1': [1, 1], '2v': [1, 2], '2h': [2, 1], '3v': [1, 3],
    '4grid': [2, 2], '6grid': [2, 3],
  }
  const grid = dimensions[preset]
  if (!grid) throw new RangeError('Unknown layout preset')
  const [columns, rows] = grid
  return Array.from({ length: columns * rows }, (_, index) => ({
    x: (index % columns) / columns, y: Math.floor(index / columns) / rows,
    width: 1 / columns, height: 1 / rows,
  }))
}

/** Source-window controls; pan is a source-space crop centre, not a layer translation. */
export interface LayoutCropOptions {
  /** Magnification relative to crop-to-fill. Clamped to [1, 32]; default 1. */
  zoom?: number
  /** Desired source-normalized crop centre; clamped so the crop stays in the source. */
  center?: { x: number; y: number }
}

/** Crop and complete transform to apply together in one history batch. */
export interface LayoutImageFit {
  crop: Rect
  transform: Transform
  /** Apply to ImageLayerData together with crop for seam-free cell edges. */
  pixelSnap: true
}

/**
 * Fill a fixed cell without bleed. Zoom/pan alter only the source crop, never
 * the cell bounds. intrinsic must describe the decoded, orientation-corrected
 * source. Recompute after source replacement or document resize.
 * Throws RangeError for non-finite controls, invalid sizes or out-of-document cells.
 * Apply transform with layer/transform and crop + pixelSnap with layer/patchData in one batch.
 * General layer gestures must not subsequently move/rotate/scale a fixed cell.
 */
export function fitImageToLayoutCell(
  cell: Rect, documentSize: Size, intrinsic: Size, options: LayoutCropOptions = {},
): LayoutImageFit {
  for (const size of [documentSize, intrinsic]) {
    if (![size.width, size.height].every((v) => Number.isFinite(v) && v > 0)) {
      throw new RangeError('Layout sizes must be finite and positive')
    }
  }
  if (![cell.x, cell.y, cell.width, cell.height].every(Number.isFinite) ||
      cell.x < 0 || cell.y < 0 || cell.width <= 0 || cell.height <= 0 ||
      cell.x + cell.width > 1 + 1e-12 || cell.y + cell.height > 1 + 1e-12) {
    throw new RangeError('Layout cell must lie inside the document')
  }
  const zoom = options.zoom ?? 1
  const center = options.center ?? { x: 0.5, y: 0.5 }
  if (![zoom, center.x, center.y].every(Number.isFinite)) {
    throw new RangeError('Layout controls must be finite')
  }
  const base = centeredCropForAspect(intrinsic,
    (cell.width * documentSize.width) / (cell.height * documentSize.height))
  const factor = Math.max(1, Math.min(32, zoom))
  const width = base.width / factor
  const height = base.height / factor
  return {
    pixelSnap: true,
    crop: {
      x: Math.max(0, Math.min(1 - width, center.x - width / 2)),
      y: Math.max(0, Math.min(1 - height, center.y - height / 2)), width, height,
    },
    transform: {
      x: cell.x + cell.width / 2, y: cell.y + cell.height / 2,
      scale: cell.width, rotation: 0, anchor: { x: 0.5, y: 0.5 },
      flipX: false, flipY: false,
    },
  }
}

/** The transform patch that moves a layer into a cell, leaving its other fields alone. */
export function cellToTransformPatch(cell: LayoutCell): Partial<Transform> {
  return { x: cell.x, y: cell.y, scale: cell.scale, rotation: 0 }
}

/**
 * The box a photo draws into when it fills one cell, in document pixels.
 *
 * The cell fixes the box: `fitImageToLayoutCell` picks a crop whose aspect
 * matches the cell, so zooming and panning inside it move the source window
 * and leave the box alone. That is what makes a live crop expressible as a
 * source-space override at all, and it is why a cell's bounds cannot drift
 * while a gesture is running.
 *
 * Paired with `imageSourceTransform` from `@pictor-sdk/skia`, this is
 * everything a host needs to draw an uncommitted crop from a worklet, using
 * the renderer's own arithmetic rather than a second copy of it.
 *
 * @experimental
 */
export function layoutCellBox(cell: Rect, documentSize: Size): Size {
  'worklet'
  return {
    width: cell.width * documentSize.width,
    height: cell.height * documentSize.height,
  }
}
