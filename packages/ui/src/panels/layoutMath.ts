import { type Size, type Transform } from '@pictor-sdk/core'

/** The bundled multi-photo arrangements, by cell count and split direction. */
export type LayoutPreset = '1' | '2v' | '2h' | '3v' | '4grid'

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
  switch (preset) {
    case '1':
      return [{ x: 0.5, y: 0.5, scale: 1 }]
    case '2v': // two rows
      return [
        { x: 0.5, y: 0.25, scale: 1 },
        { x: 0.5, y: 0.75, scale: 1 },
      ]
    case '2h': // two columns
      return [
        { x: 0.25, y: 0.5, scale: 0.5 },
        { x: 0.75, y: 0.5, scale: 0.5 },
      ]
    case '3v':
      return [
        { x: 0.5, y: 1 / 6, scale: 1 },
        { x: 0.5, y: 0.5, scale: 1 },
        { x: 0.5, y: 5 / 6, scale: 1 },
      ]
    case '4grid':
      return [
        { x: 0.25, y: 0.25, scale: 0.5 },
        { x: 0.75, y: 0.25, scale: 0.5 },
        { x: 0.25, y: 0.75, scale: 0.5 },
        { x: 0.75, y: 0.75, scale: 0.5 },
      ]
    default: {
      const _exhaustive: never = preset
      void _exhaustive
      return [{ x: 0.5, y: 0.5, scale: 1 }]
    }
  }
}

/** The transform patch that moves a layer into a cell, leaving its other fields alone. */
export function cellToTransformPatch(cell: LayoutCell): Partial<Transform> {
  return { x: cell.x, y: cell.y, scale: cell.scale, rotation: 0 }
}
