import { beforeEach, describe, expect, it, vi } from 'vitest'
const mocks = vi.hoisted(() => ({ record: vi.fn(), surface: vi.fn() }))
vi.mock('@shopify/react-native-skia', () => ({ drawAsPicture: mocks.record, Skia: { Surface: { Make: mocks.surface, MakeOffscreen: () => { throw Error('GPU allocation forbidden') } } } }))
import { drawOwnedImage } from '../src/ownedImage'

describe('offscreen resource ownership', () => {
  const calls: string[] = []
  const picture = { dispose: () => calls.push('picture') }
  const raster = { dispose: () => calls.push('raster') }
  const surface = { getCanvas: () => ({ drawPicture: () => calls.push('draw') }), flush: () => calls.push('flush'),
    makeImageSnapshot: vi.fn(() => raster), dispose: () => calls.push('surface') }
  beforeEach(() => { calls.length = 0; vi.clearAllMocks(); mocks.record.mockResolvedValue(picture); mocks.surface.mockReturnValue(surface); surface.makeImageSnapshot.mockReturnValue(raster) })
  it('returns CPU-owned pixels without allocating any GPU surface', async () => {
    expect(await drawOwnedImage(null as never, { width: 10, height: 20 })).toBe(raster)
    expect(calls).toEqual(['draw', 'flush', 'surface', 'picture'])
    expect(mocks.surface).toHaveBeenCalledWith(10, 20)
  })
  it('requests cleanup on snapshot failure (native reclamation is GC-owned)', async () => {
    surface.makeImageSnapshot.mockImplementationOnce(() => { throw Error('snapshot') })
    await expect(drawOwnedImage(null as never, { width: 10, height: 20 })).rejects.toThrow('snapshot')
    expect(calls.slice(-2)).toEqual(['surface', 'picture'])
  })
  it('requests picture cleanup if surface allocation fails', async () => {
    mocks.surface.mockReturnValue(null)
    await expect(drawOwnedImage(null as never, { width: 10, height: 20 })).rejects.toThrow('surface')
    expect(calls).toEqual(['picture'])
  })
})
