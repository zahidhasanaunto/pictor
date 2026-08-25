import { describe, expect, it } from 'vitest'
import { clampFillRadius, perLineBoxes } from '../src/renderers/textFill'

describe('perLine text fill geometry (@experimental)', () => {
  it('pads each line box and drops empty lines', () => {
    const boxes = perLineBoxes(
      [
        { x: 10, y: 0, width: 100, height: 20 },
        { x: 30, y: 20, width: 0, height: 20 }, // empty line
        { x: 20, y: 40, width: 60, height: 20 },
      ],
      4,
    )
    expect(boxes).toHaveLength(2)
    expect(boxes[0]).toEqual({ x: 6, y: -4, width: 108, height: 28 })
    expect(boxes[1]).toEqual({ x: 16, y: 36, width: 68, height: 28 })
  })

  it('clamps the radius to half the smallest box edge', () => {
    const box = { x: 0, y: 0, width: 40, height: 20 }
    expect(clampFillRadius(6, box)).toBe(6)
    expect(clampFillRadius(50, box)).toBe(10)
    expect(clampFillRadius(50, { ...box, width: 12 })).toBe(6)
  })
})
