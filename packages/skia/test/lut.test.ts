import { describe, expect, it } from 'vitest'
import { lutLayout, lutShaderSource, lutTexel } from '../src/math/lut'

describe('LUT strip coordinate math', () => {
  it('64³ lays out as 8×8 tiles of 64 = 512px strip', () => {
    expect(lutLayout(64)).toEqual({ size: 64, tilesPerRow: 8, stripSize: 512 })
    expect(lutLayout(16)).toEqual({ size: 16, tilesPerRow: 4, stripSize: 64 })
  })

  it('rejects non-square tile counts', () => {
    expect(() => lutLayout(32)).toThrow(/perfect square/)
  })

  it('black maps to the first texel, white to the last', () => {
    const layout = lutLayout(64)
    expect(lutTexel(0, 0, 0, layout)).toEqual({ x: 0, y: 0 })
    expect(lutTexel(1, 1, 1, layout)).toEqual({ x: 511, y: 511 })
  })

  it('blue selects the tile: b-slice k lives at tile (k%8, k/8)', () => {
    const layout = lutLayout(64)
    // slice 1 → tile (1,0): x offset 64
    expect(lutTexel(0, 0, 1 / 63, layout)).toEqual({ x: 64, y: 0 })
    // slice 8 → tile (0,1): y offset 64
    expect(lutTexel(0, 0, 8 / 63, layout)).toEqual({ x: 0, y: 64 })
    // slice 63 → tile (7,7)
    expect(lutTexel(0, 0, 1, layout)).toEqual({ x: 7 * 64, y: 7 * 64 })
  })

  it('red walks x within a tile, green walks y', () => {
    const layout = lutLayout(64)
    expect(lutTexel(32 / 63, 0, 0, layout)).toEqual({ x: 32, y: 0 })
    expect(lutTexel(0, 40 / 63, 0, layout)).toEqual({ x: 0, y: 40 })
  })

  it('out-of-range input clamps into the cube', () => {
    const layout = lutLayout(64)
    expect(lutTexel(-1, 2, 0.5, layout).x).toBeGreaterThanOrEqual(0)
    expect(lutTexel(2, -1, 0.5, layout).y % 64).toBe(0)
  })

  it('shader source embeds the layout constants and uniforms', () => {
    const src = lutShaderSource(64)
    expect(src).toContain('SIZE = 64.0')
    expect(src).toContain('TILES = 8.0')
    expect(src).toContain('uniform shader lut')
    expect(src).toContain('uniform float intensity')
    expect(src).toContain('mix(color.rgb, graded')
  })
})
