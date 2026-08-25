import { describe, expect, it } from 'vitest'
import {
  createRegistry,
  defaultHitTest,
  docPointToLayerLocal,
  hitTestDocument,
  layerBoxPx,
  layerNaturalSize,
  POST_PROFILE,
  snapCenter,
  snapRotation,
  type EditorPlugin,
  type Layer,
} from '../src'
import { doc, imageLayer } from './helpers'

const square = { width: 0.5, height: 0.5 } // natural, doc-width units

function layerAt(overrides: Partial<Layer['transform']>, base: Layer = imageLayer('a')): Layer {
  return { ...base, transform: { ...base.transform, ...overrides } }
}

describe('docPointToLayerLocal', () => {
  // doc is 1080×1350; a 0.5-natural square at scale 1 is 540×540 px
  it('identity transform: centre of layer = (0.5, 0.5)', () => {
    const d = doc()
    const layer = layerAt({})
    const local = docPointToLayerLocal({ x: 0.5, y: 0.5 }, layer, square, d)
    expect(local.x).toBeCloseTo(0.5)
    expect(local.y).toBeCloseTo(0.5)
  })

  it('point at the layer corner maps to local (0,0)', () => {
    const d = doc()
    const layer = layerAt({})
    // top-left corner: centre − half box: (540−270)/1080, (675−270)/1350
    const local = docPointToLayerLocal({ x: 270 / 1080, y: 405 / 1350 }, layer, square, d)
    expect(local.x).toBeCloseTo(0)
    expect(local.y).toBeCloseTo(0)
  })

  it('rotation is inverted: 90°-rotated layer maps rotated points back inside', () => {
    const d = doc()
    const layer = layerAt({ rotation: Math.PI / 2 })
    // y-down screen space: +90° turns the layer clockwise, so a point right
    // of centre in doc space sits ABOVE centre in layer-local space
    const local = docPointToLayerLocal({ x: 0.5 + 100 / 1080, y: 0.5 }, layer, square, d)
    expect(local.x).toBeCloseTo(0.5)
    expect(local.y).toBeCloseTo(0.5 - 100 / 540)
  })

  it('anchor offsets shift the local origin', () => {
    const d = doc()
    const layer = layerAt({ anchor: { x: 0, y: 0 } })
    // the anchor itself always maps to the anchor point in local coords
    const local = docPointToLayerLocal({ x: 0.5, y: 0.5 }, layer, square, d)
    expect(local.x).toBeCloseTo(0)
    expect(local.y).toBeCloseTo(0)
  })

  it('flipX mirrors local x about the anchor', () => {
    const d = doc()
    const plain = layerAt({})
    const flipped = layerAt({ flipX: true })
    const point = { x: 0.5 + 100 / 1080, y: 0.5 }
    const a = docPointToLayerLocal(point, plain, square, d)
    const b = docPointToLayerLocal(point, flipped, square, d)
    expect(b.x).toBeCloseTo(1 - a.x)
    expect(b.y).toBeCloseTo(a.y)
  })

  it('scale changes the box: half-scale doubles local distances', () => {
    const d = doc()
    const layer = layerAt({ scale: 0.5 })
    const local = docPointToLayerLocal({ x: 0.5 + 100 / 1080, y: 0.5 }, layer, square, d)
    expect(local.x).toBeCloseTo(0.5 + 100 / 270)
  })

  it('defaultHitTest bounds the unit box', () => {
    expect(defaultHitTest({ x: 0.5, y: 0.5 })).toBe(true)
    expect(defaultHitTest({ x: -0.01, y: 0.5 })).toBe(false)
    expect(defaultHitTest({ x: 0.5, y: 1.01 })).toBe(false)
  })
})

describe('hitTestDocument', () => {
  const registry = createRegistry(POST_PROFILE)

  it('top-most layer wins; hidden and locked are skipped', () => {
    const bottom = imageLayer('bottom')
    const top = imageLayer('top')
    const d = doc(bottom, top)
    expect(hitTestDocument(d, { x: 0.5, y: 0.5 }, registry)?.id).toBe('top')

    const d2 = doc(bottom, { ...top, hidden: true })
    expect(hitTestDocument(d2, { x: 0.5, y: 0.5 }, registry)?.id).toBe('bottom')

    const d3 = doc(bottom, { ...top, locked: true })
    expect(hitTestDocument(d3, { x: 0.5, y: 0.5 }, registry)?.id).toBe('bottom')
  })

  it('misses everything → undefined', () => {
    const d = doc(imageLayer('a'))
    expect(hitTestDocument(d, { x: 0.01, y: 0.01 }, registry)).toBeUndefined()
  })

  it('rotated layers hit-test in their rotated frame', () => {
    // image layer is full-width: 1080×864 px (intrinsic 1000×800) at centre.
    // Rotate 90°: the box is now 864 wide × 1080 tall on screen.
    const layer = layerAt({ rotation: Math.PI / 2 }, imageLayer('r'))
    const d = doc(layer)
    // a point 500px above centre in doc space is inside the rotated tall box
    expect(hitTestDocument(d, { x: 0.5, y: (675 - 500) / 1350 }, registry)?.id).toBe('r')
    // 500px to the right of centre is outside (box half-width is 432)
    expect(hitTestDocument(d, { x: (540 + 500) / 1080, y: 0.5 }, registry)).toBeUndefined()
  })

  it('per-type hitTest override is honoured', () => {
    const plugin: EditorPlugin = {
      id: 'p',
      layerTypes: [
        {
          type: 'acme.ring',
          defaultData: {},
          render: () => null,
          measure: () => ({ width: 0.5, height: 0.5 }),
          // only the outer rim counts as a hit
          hitTest: (_data, local) => {
            const dx = local.x - 0.5
            const dy = local.y - 0.5
            const r = Math.hypot(dx, dy)
            return r > 0.4 && r < 0.5
          },
        },
      ],
    }
    const reg = createRegistry(POST_PROFILE, [plugin])
    const ring: Layer = { ...imageLayer('ring'), type: 'acme.ring', data: {} }
    const d = doc(ring)
    expect(hitTestDocument(d, { x: 0.5, y: 0.5 }, reg)).toBeUndefined() // centre hole
    // left rim: local x ≈ 0.05 → r ≈ 0.45
    expect(hitTestDocument(d, { x: 0.5 - 243 / 1080, y: 0.5 }, reg)?.id).toBe('ring')
  })

  it('layerNaturalSize falls back when no measure exists', () => {
    const reg = createRegistry(POST_PROFILE)
    const alien: Layer = { ...imageLayer('x'), type: 'unknown.type', data: {} }
    expect(layerNaturalSize(alien, reg, doc())).toEqual({ width: 0.5, height: 0.5 })
  })

  it('layerBoxPx multiplies natural × scale × doc width', () => {
    const d = doc()
    const layer = layerAt({ scale: 2 })
    expect(layerBoxPx(layer, { width: 0.5, height: 0.25 }, d)).toEqual({
      width: 1080,
      height: 540,
    })
  })
})

describe('snapping', () => {
  it('rotation snaps to 0/90/180/270 within 4°', () => {
    const deg = (d: number) => (d * Math.PI) / 180
    expect(snapRotation(deg(3))).toEqual({ value: 0, snapped: true })
    expect(snapRotation(deg(-3.9))).toEqual({ value: -0, snapped: true })
    expect(snapRotation(deg(87))).toEqual({ value: Math.PI / 2, snapped: true })
    expect(snapRotation(deg(184))).toEqual({ value: Math.PI, snapped: true })
    expect(snapRotation(deg(45)).snapped).toBe(false)
    expect(snapRotation(deg(5)).snapped).toBe(false)
    // exact threshold snaps
    expect(snapRotation(deg(4)).snapped).toBe(true)
  })

  it('centre snap catches 0.5 ± 0.02', () => {
    expect(snapCenter(0.505)).toEqual({ value: 0.5, snapped: true })
    expect(snapCenter(0.48)).toEqual({ value: 0.5, snapped: true })
    expect(snapCenter(0.4799).snapped).toBe(false)
    expect(snapCenter(0.9).snapped).toBe(false)
  })
})
