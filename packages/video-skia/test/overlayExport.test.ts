import { describe, expect, it } from 'vitest'
import type { VideoScene } from '@pictor/video-core'
import { describeResourceProblem, prepareOverlayExports } from '../src/overlayExport'
import { createOverlayRegistry } from '../src/overlays'
import type {
  OverlayExportPreparation,
  OverlayExportResource,
  OverlayRenderer,
} from '../src/overlays'

const resource = (over: Partial<OverlayExportResource> = {}): OverlayExportResource => ({
  overlayId: 'o1',
  resourceId: 'r1',
  size: { width: 300, height: 120 },
  rasterWidth: 600,
  rasterHeight: 240,
  format: 'rgba8888',
  premultiplied: false,
  colorSpace: 'srgb',
  file: '/tmp/r1.rgba',
  byteLength: 600 * 240 * 4,
  checksum: 12345,
  ...over,
})

const scene = (
  overlays: { overlayId: string; resourceId: string; kind: string }[],
): VideoScene => ({
  version: 2,
  timeUs: 0,
  projectSize: { width: 1080, height: 1920 },
  commands: [
    { op: 'clear', color: '#ff000000' },
    ...overlays.map((o, i) => ({
      op: 'overlay' as const,
      overlayId: o.overlayId,
      kind: o.kind,
      resourceId: o.resourceId,
      matrix: [1, 0, 0, 1, 0, 0] as [number, number, number, number, number, number],
      opacity: 1,
      z: i,
    })),
  ],
})

const renderer = (
  types: string[],
  prepare?: (id: string) => OverlayExportPreparation,
): OverlayRenderer => ({
  types,
  measure: () => ({ status: 'ready', size: { width: 300, height: 120 } }),
  draw: () => 'drawn',
  ...(prepare ? { prepareExport: (id: string) => prepare(id) } : {}),
})

describe('a descriptor is checked before it can travel', () => {
  it('accepts a well-formed one', () => {
    expect(describeResourceProblem(resource())).toBeNull()
  })

  it('rejects a byte length that is not width x height x 4', () => {
    // The one relation that makes a raw sidecar self-checking. Without it a
    // truncated file is only discovered by a backend reading past its end.
    expect(describeResourceProblem(resource({ byteLength: 999 }))).toMatch(/byteLength/)
  })

  it('rejects a non-integer or non-positive raster size', () => {
    expect(describeResourceProblem(resource({ rasterWidth: 0 }))).toMatch(/rasterWidth/)
    expect(describeResourceProblem(resource({ rasterHeight: 12.5 }))).toMatch(/rasterHeight/)
  })

  it('rejects a project-space size that cannot place anything', () => {
    expect(describeResourceProblem(resource({ size: { width: 0, height: 10 } }))).toMatch(/size/)
  })

  it('rejects formats and colour spaces it does not define', () => {
    expect(
      describeResourceProblem(resource({ format: 'bgra8888' as 'rgba8888' })),
    ).toMatch(/format/)
    expect(
      describeResourceProblem(resource({ colorSpace: 'display-p3' as 'srgb' })),
    ).toMatch(/colour space/)
  })

  it('rejects a missing sidecar path', () => {
    expect(describeResourceProblem(resource({ file: '' }))).toMatch(/sidecar/)
  })
})

describe('preparing a scene', () => {
  it('collects a resource per overlay', () => {
    const registry = createOverlayRegistry([
      renderer(['sticker'], () => ({ status: 'ready', resource: resource() })),
    ])
    const plan = prepareOverlayExports(
      scene([{ overlayId: 'o1', resourceId: 'res', kind: 'sticker' }]),
      registry,
      {},
      2,
    )
    expect(plan.resources).toHaveLength(1)
    expect(plan.pending).toHaveLength(0)
    expect(plan.invalid).toHaveLength(0)
  })

  it('passes the raster scale through and nothing else about the output', () => {
    let seen: number | null = null
    const registry = createOverlayRegistry([
      {
        types: ['sticker'],
        measure: () => ({ status: 'ready', size: { width: 300, height: 120 } }),
        draw: () => 'drawn',
        prepareExport: (_id, _res, context) => {
          seen = context.rasterScale
          // Project size reaches the renderer; output size does not exist here.
          expect(context.projectSize).toEqual({ width: 1080, height: 1920 })
          return { status: 'ready', resource: resource() }
        },
      },
    ])
    prepareOverlayExports(
      scene([{ overlayId: 'o1', resourceId: 'res', kind: 'sticker' }]),
      registry,
      {},
      3.5,
    )
    expect(seen).toBe(3.5)
  })

  it('separates pending from invalid, because an exporter treats them differently', () => {
    const registry = createOverlayRegistry([
      renderer(['waiting'], () => ({ status: 'pending' })),
      renderer(['broken'], () => ({ status: 'invalid', reason: 'no glyphs' })),
    ])
    const plan = prepareOverlayExports(
      scene([
        { overlayId: 'a', resourceId: 'ra', kind: 'waiting' },
        { overlayId: 'b', resourceId: 'rb', kind: 'broken' },
      ]),
      registry,
      {},
      1,
    )
    expect(plan.pending).toEqual(['a'])
    expect(plan.invalid).toEqual([{ overlayId: 'b', kind: 'broken', reason: 'no glyphs' }])
    expect(plan.resources).toHaveLength(0)
  })

  it('fails an unregistered overlay type by name rather than dropping it', () => {
    const plan = prepareOverlayExports(
      scene([{ overlayId: 'ghost', resourceId: 'r', kind: 'confetti' }]),
      createOverlayRegistry([]),
      {},
      1,
    )
    expect(plan.resources).toHaveLength(0)
    expect(plan.invalid[0]!.overlayId).toBe('ghost')
    expect(plan.invalid[0]!.kind).toBe('confetti')
    expect(plan.invalid[0]!.reason).toMatch(/no renderer claims/)
  })

  it('fails a renderer that draws in preview but has no portable form', () => {
    // The rule this whole module exists for: a host overlay without an export
    // resource must stop the export, naming itself, never silently vanish.
    const plan = prepareOverlayExports(
      scene([{ overlayId: 'o1', resourceId: 'r', kind: 'sticker' }]),
      createOverlayRegistry([renderer(['sticker'])]),
      {},
      1,
    )
    expect(plan.invalid[0]!.reason).toMatch(/no prepareExport/)
    expect(plan.invalid[0]!.kind).toBe('sticker')
  })

  it('refuses two overlays claiming one resource id', () => {
    const registry = createOverlayRegistry([
      renderer(['sticker'], (id) => ({
        status: 'ready',
        resource: resource({ overlayId: id, resourceId: 'shared' }),
      })),
    ])
    const plan = prepareOverlayExports(
      scene([
        { overlayId: 'a', resourceId: 'ra', kind: 'sticker' },
        { overlayId: 'b', resourceId: 'rb', kind: 'sticker' },
      ]),
      registry,
      {},
      1,
    )
    // The first wins; the second is a collision, because ids address bytes on
    // the far side of a boundary and the backend would draw one under both.
    expect(plan.resources).toHaveLength(1)
    expect(plan.invalid[0]!.reason).toMatch(/already used by overlay 'a'/)
  })

  it('rejects a malformed descriptor even when the renderer says ready', () => {
    const registry = createOverlayRegistry([
      renderer(['sticker'], () => ({ status: 'ready', resource: resource({ byteLength: 7 }) })),
    ])
    const plan = prepareOverlayExports(
      scene([{ overlayId: 'o1', resourceId: 'r', kind: 'sticker' }]),
      registry,
      {},
      1,
    )
    expect(plan.resources).toHaveLength(0)
    expect(plan.invalid[0]!.reason).toMatch(/byteLength/)
  })

  it('ignores commands that are not overlays', () => {
    const plan = prepareOverlayExports(
      {
        version: 2,
        timeUs: 0,
        projectSize: { width: 100, height: 100 },
        commands: [{ op: 'clear', color: '#ff000000' }],
      },
      createOverlayRegistry([]),
      {},
      1,
    )
    expect(plan.resources).toHaveLength(0)
    expect(plan.invalid).toHaveLength(0)
  })
})
