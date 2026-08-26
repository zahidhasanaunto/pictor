import { describe, expect, it } from 'vitest'
import { applyDetent } from '../src/components/Slider'
import { mergeSlots } from '../src/Editor'
import { BUILTIN_PANELS, resolvePanel } from '../src/ToolPanelHost'
import {
  canvasSizeForAspect,
  centeredCropForAspect,
  radiansToStraighten,
  straightenToRadians,
} from '../src/panels/cropMath'

describe('slots', () => {
  it('defaults fill every region', () => {
    const slots = mergeSlots()
    expect(slots.TopBar).toBeTruthy()
    expect(slots.CanvasStage).toBeTruthy()
    expect(slots.ToolRail).toBeTruthy()
    expect(slots.ToolPanelHost).toBeTruthy()
  })

  it('overriding one slot leaves the others intact (editor still functions)', () => {
    const Custom = () => null
    const slots = mergeSlots({ TopBar: Custom })
    expect(slots.TopBar).toBe(Custom)
    expect(slots.ToolRail).toBe(mergeSlots().ToolRail)
  })

  it('null removes a slot', () => {
    expect(mergeSlots({ ToolRail: null }).ToolRail).toBeNull()
  })
})

describe('panel routing', () => {
  it('built-in tool ids resolve to built-in panels', () => {
    expect(resolvePanel('filter', undefined)).toBe(BUILTIN_PANELS.filter)
    expect(resolvePanel('adjust', undefined)).toBe(BUILTIN_PANELS.adjust)
    expect(resolvePanel('crop', undefined)).toBe(BUILTIN_PANELS.crop)
    expect(resolvePanel('layers', undefined)).toBe(BUILTIN_PANELS.layers)
  })

  it('a plugin Panel wins over the built-in', () => {
    const Custom = () => null
    expect(resolvePanel('filter', Custom)).toBe(Custom)
    expect(resolvePanel('acme.priceTag', Custom)).toBe(Custom)
  })

  it('no tool / unknown tool → null', () => {
    expect(resolvePanel(null, undefined)).toBeNull()
    expect(resolvePanel('unknown', undefined)).toBeNull()
  })
})

describe('crop math', () => {
  it('canvas keeps width, height follows aspect', () => {
    expect(canvasSizeForAspect({ width: 1080, height: 1350 }, 1)).toEqual({
      width: 1080,
      height: 1080,
    })
    expect(canvasSizeForAspect({ width: 1080, height: 1350 }, 16 / 9)).toEqual({
      width: 1080,
      height: 608,
    })
    // free keeps the current canvas
    expect(canvasSizeForAspect({ width: 1080, height: 1350 }, 'free')).toEqual({
      width: 1080,
      height: 1350,
    })
  })

  it('centred crop matches requested aspect within the source', () => {
    // 4000×3000 source (4:3), request 1:1 → crop the sides
    const square = centeredCropForAspect({ width: 4000, height: 3000 }, 1)
    expect(square.height).toBe(1)
    expect(square.width).toBeCloseTo(0.75)
    expect(square.x).toBeCloseTo(0.125)
    // request 16:9 from a 1:1 source → crop top/bottom
    const wide = centeredCropForAspect({ width: 1000, height: 1000 }, 16 / 9)
    expect(wide.width).toBe(1)
    expect(wide.height).toBeCloseTo(9 / 16)
    expect(wide.y).toBeCloseTo((1 - 9 / 16) / 2)
    // resulting pixel aspect is exact
    const pxAspect = (wide.width * 1000) / (wide.height * 1000)
    expect(pxAspect).toBeCloseTo(16 / 9)
  })

  it('straighten dial maps ±1 ↔ ±45° and clamps', () => {
    expect(straightenToRadians(1)).toBeCloseTo(Math.PI / 4)
    expect(straightenToRadians(-1)).toBeCloseTo(-Math.PI / 4)
    expect(straightenToRadians(5)).toBeCloseTo(Math.PI / 4)
    expect(radiansToStraighten(straightenToRadians(0.5))).toBeCloseTo(0.5)
  })
})

describe('slider detent', () => {
  it('snaps centred sliders to 0 inside the detent window', () => {
    expect(applyDetent(0.03, true)).toBe(0)
    expect(applyDetent(-0.049, true)).toBe(0)
    expect(applyDetent(0.06, true)).toBe(0.06)
    // non-centred sliders (intensity 0..1) never detent
    expect(applyDetent(0.03, false)).toBe(0.03)
  })
})
