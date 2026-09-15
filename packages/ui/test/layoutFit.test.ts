import { describe, expect, it } from 'vitest'
import { createDocument, createEditorStore, STORY_PROFILE, type Layer } from '@pictor-sdk/core'
import { fitImageToLayoutCell, layoutCellBounds, layoutCellBox, layoutCells, type LayoutPreset } from '../src/panels/layoutMath'

const presets: LayoutPreset[] = ['1', '2v', '2h', '3v', '4grid', '6grid']
const doc = { width: 1080, height: 1920 }

describe('fixed layout cells', () => {
  it('tiles every preset without overlaps; legacy centres remain compatible', () => {
    presets.forEach((preset, index) => {
      const cells = layoutCellBounds(preset)
      expect(cells).toHaveLength([1, 2, 2, 3, 4, 6][index]!)
      expect(cells.reduce((sum, c) => sum + c.width * c.height, 0)).toBeCloseTo(1)
      cells.forEach((a, i) => {
        const old = layoutCells(preset, doc)[i]!
        expect(old.x).toBeCloseTo(a.x + a.width / 2)
        expect(old.y).toBeCloseTo(a.y + a.height / 2)
        expect(old.scale).toBe(a.width)
        for (const b of cells.slice(i + 1)) {
          const overlap = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) *
            Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y))
          expect(overlap).toBeCloseTo(0)
        }
      })
    })
  })

  it.each(presets)('%s keeps the rendered rectangle fixed across sources, pan, zoom and document sizes', (preset) => {
    for (const size of [doc, { width: 800, height: 800 }, { width: 1920, height: 1080 }]) {
      for (const source of [{ width: 4000, height: 3000 }, { width: 800, height: 2400 }]) {
        for (const cell of layoutCellBounds(preset)) {
          for (const zoom of [0, 1, 2, 32, 100]) {
            for (const center of [{ x: -10, y: -10 }, { x: 0.5, y: 0.5 }, { x: 10, y: 10 }]) {
              const { crop, transform } = fitImageToLayoutCell(cell, size, source, { zoom, center })
              expect(fitImageToLayoutCell(cell, size, source).pixelSnap).toBe(true)
              expect(crop.x).toBeGreaterThanOrEqual(0)
              expect(crop.y).toBeGreaterThanOrEqual(0)
              expect(crop.x + crop.width).toBeLessThanOrEqual(1)
              expect(crop.y + crop.height).toBeLessThanOrEqual(1)
              const width = transform.scale * size.width
              const height = width * source.height * crop.height / (source.width * crop.width)
              expect(width).toBeCloseTo(cell.width * size.width)
              expect(height).toBeCloseTo(cell.height * size.height)
              expect(transform.x * size.width - width / 2).toBeCloseTo(cell.x * size.width)
              expect(transform.y * size.height - height / 2).toBeCloseTo(cell.y * size.height)
              expect(transform.rotation).toBe(0)
              expect(transform.anchor).toEqual({ x: 0.5, y: 0.5 })
            }
          }
        }
      }
    }
  })

  it('rejects invalid sizes, cells and controls before producing commands', () => {
    const cell = layoutCellBounds('6grid')[0]!
    expect(() => fitImageToLayoutCell(cell, doc, { width: 0, height: 1 })).toThrow(RangeError)
    expect(() => fitImageToLayoutCell({ ...cell, x: 2 }, doc, doc)).toThrow(RangeError)
    expect(() => fitImageToLayoutCell(cell, doc, doc, { zoom: NaN })).toThrow(RangeError)
    expect(() => fitImageToLayoutCell(cell, doc, doc, { center: { x: Infinity, y: 0 } })).toThrow(RangeError)
  })

  it('crop, transform and source replacement undo/redo atomically without losing image data', () => {
    const layer: Layer = { id: 'photo', type: 'image', opacity: 1, blendMode: 'normal',
      transform: { x: 0.1, y: 0.2, scale: 0.7, rotation: 0.8, anchor: { x: 0, y: 0 } },
      data: { source: 'original', intrinsic: doc, color: { adjustments: { brightness: 0.2 } } } }
    const store = createEditorStore({ profile: STORY_PROFILE, initialDocument: createDocument({ size: doc, layers: [layer] }) })
    const before = store.getState().document
    const intrinsic = { width: 4000, height: 3000 }
    const fit = fitImageToLayoutCell(layoutCellBounds('6grid')[4]!, doc, intrinsic, { zoom: 2 })
    store.dispatch({ type: 'history/beginBatch', label: 'replace layout photo' })
    store.dispatch({ type: 'layer/transform', id: layer.id, patch: fit.transform })
    store.dispatch({ type: 'layer/patchData', id: layer.id, patch: { source: 'replacement', intrinsic, crop: fit.crop, pixelSnap: fit.pixelSnap } })
    store.dispatch({ type: 'history/endBatch' })
    const after = store.getState().document
    expect(after.layers[0]!.data).toMatchObject({ source: 'replacement', crop: fit.crop, pixelSnap: true, color: { adjustments: { brightness: 0.2 } } })
    store.dispatch({ type: 'history/undo' })
    expect(store.getState().document).toEqual(before)
    store.dispatch({ type: 'history/redo' })
    expect(store.getState().document).toEqual(after)
  })
})

describe('layoutCellBox', () => {
  it('is the cell, in document pixels', () => {
    const box = layoutCellBox({ x: 0, y: 0.5, width: 1, height: 0.5 }, { width: 1080, height: 1920 })
    expect(box).toEqual({ width: 1080, height: 960 })
  })

  it('does not move when a zoom keeps the crop inside the same cell', () => {
    /*
      The property a source-space crop override depends on: zooming changes
      which part of the source shows, not how big the layer is. Asserted as the
      cropped aspect matching the box's, which is the same statement without
      reaching into the renderer's own helper for it.
    */
    const cell = { x: 0, y: 1 / 3, width: 1, height: 1 / 3 }
    const intrinsic = { width: 4000, height: 3000 }
    const box = layoutCellBox(cell, doc)
    const croppedAspect = (crop: { width: number; height: number }) =>
      (intrinsic.width * crop.width) / (intrinsic.height * crop.height)
    for (const zoom of [1, 1.5, 3, 8]) {
      const fit = fitImageToLayoutCell(cell, doc, intrinsic, { zoom })
      expect(croppedAspect(fit.crop)).toBeCloseTo(box.width / box.height, 6)
    }
  })

  it('agrees with the transform the fit produces', () => {
    const cell = { x: 0.5, y: 0, width: 0.5, height: 1 }
    const doc = { width: 1080, height: 1920 }
    const fit = fitImageToLayoutCell(cell, doc, { width: 4000, height: 3000 }, {})
    // the fit scales the layer by the cell's width; the box follows from that
    expect(fit.transform.scale * doc.width).toBeCloseTo(layoutCellBox(cell, doc).width, 9)
  })
})
