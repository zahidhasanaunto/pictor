import { describe, expect, it, vi } from 'vitest'

const calls = vi.hoisted(() => ({ crop: vi.fn(), blur: vi.fn(), shader: vi.fn() }))
vi.mock('@shopify/react-native-skia', () => ({
  TileMode: { Clamp: 'clamp', Decal: 'decal' },
  Skia: {
    XYWHRect: (x: number, y: number, width: number, height: number) => ({ x, y, width, height }),
    RuntimeEffect: { Make: () => ({}) },
    RuntimeShaderBuilder: () => ({ setUniform: () => {} }),
    ImageFilter: {
      MakeCrop: calls.crop,
      MakeBlur: calls.blur,
      MakeRuntimeShaderWithChildren: calls.shader,
    },
  },
}))
import { buildColorPipelineFilter } from '../src/pipeline'

describe('tilt-shift blur boundary', () => {
  it('clamps blur input to the logical image, not the backing allocation', () => {
    const bounded = { bounded: true }
    const composed = { composed: true }
    calls.crop.mockReturnValue(bounded)
    calls.shader.mockReturnValue(composed)
    buildColorPipelineFilter({ adjustments: {} }, null, {
      width: 1080, height: 1350,
      tiltShift: { mode: 'radial', x: 0.5, y: 0.5, radius: 0.2, feather: 0.1, rotation: 0, blur: 0.02 },
    })
    expect(calls.crop).toHaveBeenCalledWith({ x: 0, y: 0, width: 1080, height: 1350 }, 'clamp', null)
    expect(calls.blur).toHaveBeenCalledWith(expect.any(Number), expect.any(Number), 'clamp', bounded)
    expect(calls.crop).toHaveBeenLastCalledWith({ x: 0, y: 0, width: 1080, height: 1350 }, 'decal', composed)
  })
})
