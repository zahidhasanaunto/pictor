import { createDocument, IDENTITY, type Layer } from '@pictor/core'
import { describe, expect, it } from 'vitest'
import { layerPixelSize, placeLayer } from '../src/math/layout'

const doc = createDocument({ size: { width: 1000, height: 2000 } })

function layer(transform: Partial<Layer['transform']> = {}): Layer {
  return {
    id: 'l',
    type: 'image',
    transform: { ...IDENTITY, ...transform },
    opacity: 1,
    blendMode: 'normal',
    data: {},
  }
}

describe('layer layout math', () => {
  it('scale 1 spans the document width, height follows natural aspect', () => {
    expect(layerPixelSize({ width: 400, height: 300 }, IDENTITY, doc)).toEqual({
      width: 1000,
      height: 750,
    })
  })

  it('transform.scale multiplies against document width', () => {
    expect(layerPixelSize({ width: 100, height: 100 }, { ...IDENTITY, scale: 0.5 }, doc)).toEqual({
      width: 500,
      height: 500,
    })
  })

  it('anchor defaults to centre; x/y are normalized against width/height separately', () => {
    const p = placeLayer(layer({ x: 0.25, y: 0.75 }), { width: 100, height: 50 }, doc)
    expect(p.cx).toBe(250) // 0.25 × 1000
    expect(p.cy).toBe(1500) // 0.75 × 2000
    expect(p.ax).toBe(0.5)
    expect(p.ay).toBe(0.5)
  })

  it('explicit anchor and flips carry through', () => {
    const p = placeLayer(
      layer({ anchor: { x: 0, y: 1 }, flipX: true, rotation: Math.PI / 2 }),
      { width: 100, height: 100 },
      doc,
    )
    expect(p.ax).toBe(0)
    expect(p.ay).toBe(1)
    expect(p.flipX).toBe(true)
    expect(p.flipY).toBe(false)
    expect(p.rotation).toBeCloseTo(Math.PI / 2)
  })

  it('degenerate natural size does not divide by zero', () => {
    const p = placeLayer(layer(), { width: 0, height: 0 }, doc)
    expect(Number.isFinite(p.height)).toBe(true)
  })
})
