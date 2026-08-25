import { describe, expect, it, vi } from 'vitest'
import {
  createDraftStore,
  createRegistry,
  distanceToStroke,
  estimateTextSize,
  hitTestDocument,
  serialize,
  smoothStroke,
  STORY_PROFILE,
  type DraftStorage,
  type Layer,
  type Stroke,
} from '../src'
import { doc } from './helpers'

describe('stroke smoothing', () => {
  const pts = [
    { x: 0, y: 0 },
    { x: 0.5, y: 0.2 },
    { x: 1, y: 0 },
  ]

  it('produces one cubic segment per input segment, through the points', () => {
    const segs = smoothStroke(pts)
    expect(segs).toHaveLength(2)
    expect(segs[0]!.p0).toEqual(pts[0])
    expect(segs[0]!.p1).toEqual(pts[1])
    expect(segs[1]!.p1).toEqual(pts[2])
    // continuity: segment joins share the point
    expect(segs[1]!.p0).toEqual(segs[0]!.p1)
  })

  it('tension 0 degenerates to straight lines (controls on the chord)', () => {
    const segs = smoothStroke(pts, 0)
    expect(segs[0]!.c1).toEqual({ x: 0, y: 0 })
    expect(segs[0]!.c2).toEqual({ x: 0.5, y: 0.2 })
  })

  it('handles degenerate inputs', () => {
    expect(smoothStroke([])).toEqual([])
    expect(smoothStroke([{ x: 0.5, y: 0.5 }])).toEqual([])
  })
})

describe('distance hit-test', () => {
  const line = [
    { x: 0.2, y: 0.5 },
    { x: 0.8, y: 0.5 },
  ]

  it('measures perpendicular distance to segments', () => {
    expect(distanceToStroke(line, { x: 0.5, y: 0.5 })).toBeCloseTo(0)
    expect(distanceToStroke(line, { x: 0.5, y: 0.6 })).toBeCloseTo(0.1)
    // beyond the endpoint measures to the endpoint
    expect(distanceToStroke(line, { x: 0.9, y: 0.5 })).toBeCloseTo(0.1)
    expect(distanceToStroke([], { x: 0, y: 0 })).toBe(Infinity)
    expect(distanceToStroke([{ x: 0, y: 0 }], { x: 0.3, y: 0.4 })).toBeCloseTo(0.5)
  })

  it('draw layers hit-test per stroke, not by bbox', () => {
    const registry = createRegistry(STORY_PROFILE)
    const stroke: Stroke = { points: line, color: '#fff', width: 0.02, brush: 'pen' }
    const drawLayer: Layer = {
      id: 'd',
      type: 'draw',
      transform: { x: 0.5, y: 0.5, scale: 1, rotation: 0 },
      opacity: 1,
      blendMode: 'normal',
      data: { strokes: [stroke] },
    }
    const d = { ...doc(drawLayer), size: { width: 1000, height: 1000 } }
    // on the stroke → hit
    expect(hitTestDocument(d, { x: 0.5, y: 0.5 }, registry)?.id).toBe('d')
    // inside the layer bbox but far from the stroke → miss
    expect(hitTestDocument(d, { x: 0.5, y: 0.9 }, registry)).toBeUndefined()
    // eraser strokes never hit
    const eraserOnly = {
      ...d,
      layers: [{ ...drawLayer, data: { strokes: [{ ...stroke, brush: 'eraser' as const }] } }],
    }
    expect(hitTestDocument(eraserOnly, { x: 0.5, y: 0.5 }, registry)).toBeUndefined()
  })
})

describe('text measure estimate', () => {
  it('single line: width tracks glyph count, height tracks lineHeight', () => {
    const size = estimateTextSize({
      spans: [{ text: 'hello', fontFamily: 'System', fontSize: 0.1, color: '#fff' }],
      align: 'center',
      maxWidth: 0.9,
    })
    expect(size.width).toBeCloseTo(5 * 0.1 * 0.55)
    expect(size.height).toBeCloseTo(0.1 * 1.2)
    expect(size.lines).toBe(1)
  })

  it('wraps at maxWidth and counts explicit newlines', () => {
    const size = estimateTextSize({
      spans: [
        { text: 'aaaaaaaaaa\nbb', fontFamily: 'System', fontSize: 0.2, color: '#fff', lineHeight: 1 },
      ],
      align: 'left',
      maxWidth: 0.55, // 10 chars × 0.11 = 1.1 → 2 wrapped lines
      })
    expect(size.lines).toBe(3)
    expect(size.width).toBeCloseTo(0.55)
  })
})

describe('drafts', () => {
  function memoryStorage(): DraftStorage & { map: Map<string, string> } {
    const map = new Map<string, string>()
    return {
      map,
      save: (k, j) => void map.set(k, j),
      load: (k) => map.get(k) ?? null,
      remove: (k) => void map.delete(k),
      list: () => [...map.keys()],
    }
  }

  it('round-trips documents including custom plugin layers', async () => {
    const storage = memoryStorage()
    const drafts = createDraftStore(storage)
    const custom: Layer = {
      id: 'p1',
      type: 'acme.poll',
      transform: { x: 0.5, y: 0.5, scale: 1, rotation: 0 },
      opacity: 1,
      blendMode: 'normal',
      data: { question: 'ok?', votes: [1, 2, 3] },
    }
    const d = doc(custom)
    await drafts.save('draft-1', d)
    const restored = await drafts.load('draft-1')
    expect(restored).toEqual(d)
    expect(serialize(restored!)).toBe(serialize(d))
    expect(await drafts.list()).toEqual(['draft-1'])
    await drafts.remove('draft-1')
    expect(await drafts.load('draft-1')).toBeNull()
  })

  it('runs migrations from the registry on load', async () => {
    const storage = memoryStorage()
    const up = vi.fn((d) => ({ ...d, meta: { migrated: true } }))
    const drafts = createDraftStore(storage, [{ from: 0, to: 1, up }])
    storage.map.set('old', JSON.stringify({ ...doc(), schemaVersion: 0 }))
    const restored = await drafts.load('old')
    expect(up).toHaveBeenCalled()
    expect(restored?.meta).toEqual({ migrated: true })
  })
})
