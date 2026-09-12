import { createId, type EditorStore, type Stroke } from '@pictor-sdk/core'
import { type GestureMetrics } from './controller'

/** The active brush: kind, colour and width. Width is a fraction of document width. */
export interface BrushConfig {
  brush: Stroke['brush']
  color: string
  /** 0..1 of document width */
  width: number
}

/**
 * Pure drawing controller: converts a pan gesture into a stroke on the
 * top-most draw layer (created on first use), committed as ONE undo step.
 * Live feedback comes from patching the stroke into the document on every
 * move inside the history batch.
 */
export function createDrawController(
  store: Pick<EditorStore, 'getState' | 'dispatch'>,
  getMetrics: () => GestureMetrics | null,
  getBrush: () => BrushConfig,
) {
  let drawing = false
  let layerId: string | null = null
  let points: Stroke['points'] = []
  let baseStrokes: Stroke[] = []

  function toDocPoint(xDp: number, yDp: number) {
    const metrics = getMetrics()
    if (!metrics || metrics.width === 0 || metrics.height === 0) return null
    return { x: xDp / metrics.width, y: yDp / metrics.height }
  }

  function ensureDrawLayer(): string {
    const doc = store.getState().document
    for (let i = doc.layers.length - 1; i >= 0; i--) {
      const layer = doc.layers[i]!
      if (layer.type === 'draw' && !layer.locked && !layer.hidden) return layer.id
    }
    const id = createId('draw')
    store.dispatch({
      type: 'layer/add',
      layer: {
        id,
        type: 'draw',
        transform: { x: 0.5, y: 0.5, scale: 1, rotation: 0 },
        opacity: 1,
        blendMode: 'normal',
        data: { strokes: [] },
      },
    })
    return id
  }

  function currentStroke(): Stroke {
    const brush = getBrush()
    return { points, color: brush.color, width: brush.width, brush: brush.brush }
  }

  function patch() {
    if (!layerId) return
    store.dispatch({
      type: 'layer/patchData',
      id: layerId,
      patch: { strokes: [...baseStrokes, currentStroke()] },
    })
  }

  return {
    begin(xDp: number, yDp: number) {
      const point = toDocPoint(xDp, yDp)
      if (!point || drawing) return
      drawing = true
      store.dispatch({ type: 'history/beginBatch', label: 'draw' })
      layerId = ensureDrawLayer()
      const layer = store.getState().document.layers.find((l) => l.id === layerId)
      baseStrokes = (layer?.data as { strokes?: Stroke[] } | undefined)?.strokes ?? []
      points = [point]
      patch()
    },
    move(xDp: number, yDp: number) {
      if (!drawing) return
      const point = toDocPoint(xDp, yDp)
      if (!point) return
      const last = points[points.length - 1]
      // drop sub-half-percent movements to keep strokes light
      if (last && Math.hypot(point.x - last.x, point.y - last.y) < 0.003) return
      points = [...points, point]
      patch()
    },
    end() {
      if (!drawing) return
      drawing = false
      store.dispatch({ type: 'history/endBatch' })
      layerId = null
      points = []
      baseStrokes = []
    },
    isDrawing: () => drawing,
  }
}

/** Accumulates touch points into strokes and commits them to the document. */
export type DrawController = ReturnType<typeof createDrawController>
