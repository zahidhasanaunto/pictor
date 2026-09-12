import {
  createDocument,
  createEditorStore,
  STORY_PROFILE,
  type DrawLayerData,
  type Layer,
} from '@pictor-sdk/core'
import { describe, expect, it } from 'vitest'
import { createDrawController } from '../src/gestures/drawController'
import { cellToTransformPatch, layoutCells } from '../src/panels/layoutMath'
import { layersForPanel, minimumLayerIndexForPanel } from '../src/panels/LayersPanel'

const METRICS = { width: 540, height: 960 }

function imageLayer(id: string): Layer {
  return {
    id,
    type: 'image',
    transform: { x: 0.5, y: 0.5, scale: 1, rotation: 0 },
    opacity: 1,
    blendMode: 'normal',
    data: { source: 's', intrinsic: { width: 100, height: 100 }, color: { adjustments: {} } },
  }
}

function overlay(id: string, type: 'sticker' | 'draw'): Layer {
  return {
    id,
    type,
    transform: { x: 0.5, y: 0.5, scale: 1, rotation: 0 },
    opacity: 1,
    blendMode: 'normal',
    data: type === 'draw' ? { strokes: [] } : { source: 's', intrinsic: { width: 100, height: 100 } },
  }
}

function setup(layers: Layer[] = []) {
  const store = createEditorStore({
    profile: STORY_PROFILE,
    initialDocument: createDocument({ size: { width: 1080, height: 1920 }, layers }),
  })
  const brush = { brush: 'pen' as const, color: '#fff', width: 0.01 }
  const controller = createDrawController(store, () => METRICS, () => brush)
  return { store, controller }
}

describe('built-in Story layers panel', () => {
  it('shows eligible overlays top-most first and excludes base media and drawing', () => {
    const document = createDocument({
      size: STORY_PROFILE.canvas,
      layers: [imageLayer('base'), overlay('sticker', 'sticker'), overlay('draw', 'draw'), imageLayer('photo-overlay')],
    })
    expect(
      layersForPanel(document, STORY_PROFILE.interaction?.layers).map(({ layer }) => layer.id),
    ).toEqual(['photo-overlay', 'sticker'])
    expect(minimumLayerIndexForPanel(document, STORY_PROFILE.interaction?.layers)).toBe(1)
  })

  it('keeps all layers available for profiles without eligibility restrictions', () => {
    const document = createDocument({
      size: STORY_PROFILE.canvas,
      layers: [imageLayer('base'), overlay('sticker', 'sticker')],
    })
    expect(layersForPanel(document).map(({ layer }) => layer.id)).toEqual(['sticker', 'base'])
    expect(minimumLayerIndexForPanel(document)).toBe(0)
  })
})

describe('draw controller', () => {
  it('creates a draw layer on first stroke and records ONE undo step', () => {
    const { store, controller } = setup()
    controller.begin(100, 100)
    for (let i = 1; i <= 30; i++) controller.move(100 + i * 5, 100 + i * 3)
    controller.end()

    const layers = store.getState().document.layers
    expect(layers).toHaveLength(1)
    expect(layers[0]!.type).toBe('draw')
    const data = layers[0]!.data as DrawLayerData
    expect(data.strokes).toHaveLength(1)
    expect(data.strokes[0]!.points.length).toBeGreaterThan(10)
    // normalized coordinates
    expect(data.strokes[0]!.points[0]).toEqual({ x: 100 / 540, y: 100 / 960 })

    store.dispatch({ type: 'history/undo' })
    expect(store.getState().document.layers).toHaveLength(0)
    expect(store.getState().canUndo).toBe(false) // exactly one step
  })

  it('subsequent strokes append to the same draw layer', () => {
    const { store, controller } = setup()
    controller.begin(50, 50)
    controller.move(150, 150)
    controller.end()
    controller.begin(300, 300)
    controller.move(400, 350)
    controller.end()

    const layers = store.getState().document.layers
    expect(layers).toHaveLength(1)
    expect((layers[0]!.data as DrawLayerData).strokes).toHaveLength(2)
    // each stroke is its own undo step
    store.dispatch({ type: 'history/undo' })
    expect((store.getState().document.layers[0]!.data as DrawLayerData).strokes).toHaveLength(1)
  })

  it('drops sub-threshold movements to keep strokes light', () => {
    const { store, controller } = setup()
    controller.begin(100, 100)
    for (let i = 0; i < 50; i++) controller.move(100.1 + i * 0.001, 100)
    controller.end()
    const data = store.getState().document.layers[0]!.data as DrawLayerData
    expect(data.strokes[0]!.points).toHaveLength(1)
  })
})

describe('layout grids', () => {
  const doc = { width: 1080, height: 1920 }

  it('presets provide the advertised cell counts', () => {
    expect(layoutCells('1', doc)).toHaveLength(1)
    expect(layoutCells('2v', doc)).toHaveLength(2)
    expect(layoutCells('2h', doc)).toHaveLength(2)
    expect(layoutCells('3v', doc)).toHaveLength(3)
    expect(layoutCells('4grid', doc)).toHaveLength(4)
  })

  it('cells stay inside the unit square and convert to transform patches', () => {
    for (const preset of ['1', '2v', '2h', '3v', '4grid'] as const) {
      for (const cell of layoutCells(preset, doc)) {
        expect(cell.x).toBeGreaterThan(0)
        expect(cell.x).toBeLessThan(1)
        expect(cell.y).toBeGreaterThan(0)
        expect(cell.y).toBeLessThan(1)
        const patch = cellToTransformPatch(cell)
        expect(patch.rotation).toBe(0)
        expect(patch.scale).toBe(cell.scale)
      }
    }
  })

  it('4grid centres quarter the canvas', () => {
    const cells = layoutCells('4grid', doc)
    expect(cells[0]).toEqual({ x: 0.25, y: 0.25, scale: 0.5 })
    expect(cells[3]).toEqual({ x: 0.75, y: 0.75, scale: 0.5 })
  })

  it('layout application produces one history step (via store)', () => {
    const { store } = setup([imageLayer('a'), imageLayer('b')])
    const cells = layoutCells('2v', store.getState().document.size)
    store.dispatch({ type: 'history/beginBatch', label: 'layout' })
    store.getState().document.layers.slice(0, cells.length).forEach((l, i) => {
      store.dispatch({ type: 'layer/transform', id: l.id, patch: cellToTransformPatch(cells[i]!) })
    })
    store.dispatch({ type: 'history/endBatch' })
    expect(store.getState().document.layers[0]!.transform.y).toBe(0.25)
    expect(store.getState().document.layers[1]!.transform.y).toBe(0.75)
    store.dispatch({ type: 'history/undo' })
    expect(store.getState().canUndo).toBe(false)
  })
})
