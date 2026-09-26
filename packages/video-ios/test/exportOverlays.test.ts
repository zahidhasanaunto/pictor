import { describe, expect, it } from 'vitest'
import type { VideoSceneProgram } from '@pictor-sdk/video-core'
import { overlayLayersFor, type OverlayPreparationResult } from '../src/exportOverlays'

const raster = (overlayId: string) => ({
  overlayId,
  resourceId: overlayId,
  rasterBounds: { x: 0, y: 0, width: 200, height: 60 },
  rasterWidth: 400,
  rasterHeight: 120,
  file: `/rasters/${overlayId}.rgba`,
})

const prepared = (...ids: string[]): OverlayPreparationResult => ({
  resources: ids.map(raster),
  pending: [],
  invalid: [],
})

const overlay = (overlayId: string, matrix: readonly number[] = [1, 0, 0, 1, 135, 240]) => ({
  op: 'overlay' as const,
  overlayId,
  kind: 'text',
  resourceId: overlayId,
  matrix: matrix as never,
  opacity: 1,
  z: 0,
})

const program = (...segments: { fromUs: number; toUs: number; commands: unknown[] }[]) =>
  ({
    version: 1,
    projectSize: { width: 270, height: 480 },
    durationUs: segments[segments.length - 1]?.toUs ?? 0,
    segments,
  }) as unknown as VideoSceneProgram

describe('overlayLayersFor', () => {
  it('joins consecutive segments an overlay is unchanged across into one layer', () => {
    const layers = overlayLayersFor(
      program(
        { fromUs: 0, toUs: 1_000_000, commands: [overlay('t1')] },
        { fromUs: 1_000_000, toUs: 2_000_000, commands: [overlay('t1')] },
      ),
      prepared('t1'),
      [],
    )
    expect(layers).toHaveLength(1)
    expect(layers[0]).toMatchObject({ fromUs: 0, toUs: 2_000_000, file: '/rasters/t1.rgba' })
  })

  it('emits a layer per placement when an overlay moves', () => {
    const layers = overlayLayersFor(
      program(
        { fromUs: 0, toUs: 1_000_000, commands: [overlay('t1', [1, 0, 0, 1, 10, 20])] },
        { fromUs: 1_000_000, toUs: 2_000_000, commands: [overlay('t1', [1, 0, 0, 1, 90, 20])] },
      ),
      prepared('t1'),
      [],
    )
    // Two placements the resolver never said were connected; inventing an
    // animation between them would be this package deciding how text moves.
    expect(layers.map((layer) => [layer.fromUs, layer.centreX])).toEqual([
      [0, 10],
      [1_000_000, 90],
    ])
  })

  it('does not join across a gap the overlay is off screen for', () => {
    const layers = overlayLayersFor(
      program(
        { fromUs: 0, toUs: 1_000_000, commands: [overlay('t1')] },
        { fromUs: 1_000_000, toUs: 2_000_000, commands: [] },
        { fromUs: 2_000_000, toUs: 3_000_000, commands: [overlay('t1')] },
      ),
      prepared('t1'),
      [],
    )
    expect(layers.map((layer) => [layer.fromUs, layer.toUs])).toEqual([
      [0, 1_000_000],
      [2_000_000, 3_000_000],
    ])
  })

  it('takes the centre from the matrix translation and keeps the whole matrix', () => {
    const layers = overlayLayersFor(
      program({ fromUs: 0, toUs: 1, commands: [overlay('t1', [2, 0.5, -0.5, 2, 135, 240])] }),
      prepared('t1'),
      [],
    )
    expect(layers[0]).toMatchObject({ centreX: 135, centreY: 240 })
    expect(layers[0]!.matrix).toEqual([2, 0.5, -0.5, 2, 135, 240])
  })

  it('refuses rather than exporting without an overlay that is still resolving', () => {
    const problems: string[] = []
    const layers = overlayLayersFor(
      program({ fromUs: 0, toUs: 1, commands: [overlay('t1')] }),
      { resources: [], pending: ['t1'], invalid: [] },
      problems,
    )
    expect(layers).toEqual([])
    expect(problems[0]).toMatch(/still resolving/)
  })

  it('names an overlay nothing was rasterised for', () => {
    const problems: string[] = []
    overlayLayersFor(
      program({ fromUs: 0, toUs: 1, commands: [overlay('t2')] }),
      prepared('t1'),
      problems,
    )
    expect(problems).toEqual(['overlay t2: nothing was rasterised for it'])
  })
})
