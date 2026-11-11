import { describe, expect, it } from 'vitest'
import type { VideoScene } from '@pictor-sdk/video-core'
import {
  describeResourceProblem,
  prepareOverlayExports,
  prepareProgramOverlayExports,
} from '../src/overlayExport'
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
  rasterBounds: { x: 0, y: 0, width: 300, height: 120 },
  rasterScale: 2,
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

  it('accepts bleed outside the logical box, including a negative origin', () => {
    // Stroke and shadow draw outside the measured paragraph; a raster cropped
    // to `size` would clip them, and padding without recording the offset would
    // shift the bitmap by the amount it grew.
    expect(
      describeResourceProblem(
        resource({
          rasterBounds: { x: -10, y: -6, width: 320, height: 132 },
          rasterWidth: 640,
          rasterHeight: 264,
          byteLength: 640 * 264 * 4,
        }),
      ),
    ).toBeNull()
  })

  it('rejects bounds that are empty or not finite', () => {
    expect(
      describeResourceProblem(resource({ rasterBounds: { x: 0, y: 0, width: 0, height: 120 } })),
    ).toMatch(/rasterBounds is empty/)
    expect(
      describeResourceProblem(
        resource({ rasterBounds: { x: Number.NaN, y: 0, width: 300, height: 120 } }),
      ),
    ).toMatch(/origin is not finite/)
  })

  it('rejects a raster that is not the size its bounds and scale imply', () => {
    expect(describeResourceProblem(resource({ rasterWidth: 601, byteLength: 601 * 240 * 4 })))
      .toMatch(/imply 600x240/)
  })

  it('rejects a non-positive raster scale', () => {
    expect(describeResourceProblem(resource({ rasterScale: 0 }))).toMatch(/rasterScale/)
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
    /*
      The second is a collision — ids address bytes on the far side of a
      boundary and the backend would draw one under both — and the refusal takes
      the whole plan with it, including the first overlay's resource. The plan
      is not usable, so keeping a resource in it would only be an invitation to
      export half a scene, and its sidecar has been released.
    */
    expect(plan.resources).toHaveLength(0)
    expect(plan.invalid[0]!.reason).toMatch(/already used by overlay 'a'/)
  })

  it('releases the sidecars it already staged when a later overlay refuses', () => {
    /*
      This path stages as it goes: asking a renderer for a resource produces
      bytes on disk. So a refusal partway through has already written files for
      an export that will not happen, and the caller who owns the sink is the
      only one who can take them back.
    */
    const released: string[] = []
    const registry = createOverlayRegistry([
      renderer(['sticker'], (id) =>
        id === 'b'
          ? { status: 'invalid', reason: 'no' }
          : { status: 'ready', resource: resource({ overlayId: id, file: `/tmp/${id}.rgba` }) },
      ),
    ])
    const plan = prepareOverlayExports(
      scene([
        { overlayId: 'a', resourceId: 'ra', kind: 'sticker' },
        { overlayId: 'b', resourceId: 'rb', kind: 'sticker' },
      ]),
      registry,
      {},
      1,
      (file) => released.push(file),
    )
    expect(plan.invalid).toHaveLength(1)
    expect(released).toEqual(['/tmp/a.rgba'])
    expect(plan.resources).toHaveLength(0)
  })

  it('releases nothing when every overlay is ready', () => {
    const released: string[] = []
    const registry = createOverlayRegistry([
      renderer(['sticker'], (id) => ({
        status: 'ready',
        resource: resource({ overlayId: id, resourceId: id, file: `/tmp/${id}.rgba` }),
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
      (file) => released.push(file),
    )
    expect(plan.resources).toHaveLength(2)
    expect(released).toEqual([])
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

describe('collecting across a whole program', () => {
  const segment = (ids: string[]) => ({
    commands: ids.map((id, i) => ({
      op: 'overlay' as const,
      overlayId: id,
      kind: 'sticker',
      resourceId: id,
      matrix: [1, 0, 0, 1, 0, 0] as [number, number, number, number, number, number],
      opacity: 1,
      z: i,
    })),
  })

  it('prepares an overlay that appears only in a later segment', () => {
    // The reason a per-scene pass is not enough: this one would be discovered
    // mid-export, after frames without it had already been written.
    const prepared: string[] = []
    const registry = createOverlayRegistry([
      renderer(['sticker'], (id) => {
        prepared.push(id)
        return { status: 'ready', resource: resource({ overlayId: id, resourceId: id, file: `/tmp/${id}` }) }
      }),
    ])
    const plan = prepareProgramOverlayExports(
      { segments: [segment(['a']), segment(['a', 'late'])] },
      { width: 1080, height: 1920 },
      registry,
      {},
      2,
    )
    expect(plan.resources.map((r) => r.resourceId).sort()).toEqual(['a', 'late'])
    expect(plan.invalid).toHaveLength(0)
  })

  it('prepares each resource once however many segments name it', () => {
    let calls = 0
    const registry = createOverlayRegistry([
      renderer(['sticker'], (id) => {
        calls += 1
        return { status: 'ready', resource: resource({ overlayId: id, resourceId: id, file: `/tmp/${id}` }) }
      }),
    ])
    const plan = prepareProgramOverlayExports(
      { segments: [segment(['a']), segment(['a']), segment(['a']), segment(['a'])] },
      { width: 1080, height: 1920 },
      registry,
      {},
      2,
    )
    expect(plan.resources).toHaveLength(1)
    /*
      Asked **once**, not once per segment.

      A rasteriser stages a fresh sidecar every time it is asked, so preparing
      per segment and deduplicating afterwards produced four files for one
      caption and then failed its own identity check. It also re-encoded the
      same bitmap once per segment.
    */
    expect(calls).toBe(1)
  })

  it('refuses two overlays claiming one resource id, across segments', () => {
    const registry = createOverlayRegistry([
      renderer(['sticker'], (id) => ({
        status: 'ready',
        resource: resource({ overlayId: id, resourceId: id, file: `/tmp/${id}` }),
      })),
    ])
    // Two different overlays, one id: the backend would upload whichever
    // arrived last and draw it under both names.
    const collide = {
      commands: [
        {
          op: 'overlay' as const,
          overlayId: 'second',
          kind: 'sticker',
          resourceId: 'a',
          matrix: [1, 0, 0, 1, 0, 0] as [number, number, number, number, number, number],
          opacity: 1,
          z: 0,
        },
      ],
    }
    const plan = prepareProgramOverlayExports(
      { segments: [segment(['a']), collide] },
      { width: 1080, height: 1920 },
      registry,
      {},
      2,
    )
    /*
      Nothing is staged, not even the overlay that was fine.

      This used to assert one staged resource beside the refusal, which was the
      stage-as-you-go behaviour: the valid overlay's sidecar had already been
      written by the time the collision was found. Preflight settles the whole
      batch before any bytes exist, so a refused export writes none.
    */
    expect(plan.resources).toHaveLength(0)
    expect(plan.invalid[0]!.reason).toMatch(/already used by overlay 'a'/)
  })

  it('prepares one overlay naming different frame resources once each', () => {
    const prepared: string[] = []
    const registry = createOverlayRegistry([
      {
        types: ['sticker'],
        measure: () => ({ status: 'ready', size: { width: 300, height: 120 } }),
        draw: () => 'drawn',
        prepareExport: (id, _resource, context) => {
          prepared.push(context.resourceId)
          return {
            status: 'ready',
            resource: resource({ overlayId: id, resourceId: context.resourceId, file: `/tmp/${context.resourceId}` }),
          }
        },
      },
    ])
    const moved = {
      commands: [
        {
          op: 'overlay' as const,
          overlayId: 'a',
          kind: 'sticker',
          resourceId: 'different',
          matrix: [1, 0, 0, 1, 0, 0] as [number, number, number, number, number, number],
          opacity: 1,
          z: 0,
        },
      ],
    }
    const plan = prepareProgramOverlayExports(
      { segments: [segment(['a']), moved] },
      { width: 1080, height: 1920 },
      registry,
      {},
      2,
    )
    expect(plan.invalid).toHaveLength(0)
    expect(plan.resources.map((item) => item.resourceId)).toEqual(['a', 'different'])
    expect(prepared).toEqual(['a', 'different'])
  })

  it('does not let a segment timestamp reach the renderer', () => {
    const seen: number[] = []
    const registry = createOverlayRegistry([
      {
        types: ['sticker'],
        measure: () => ({ status: 'ready', size: { width: 300, height: 120 } }),
        draw: () => 'drawn',
        prepareExport: (id, _res, context) => {
          seen.push(context.timeUs)
          return { status: 'ready', resource: resource({ overlayId: id, resourceId: context.resourceId }) }
        },
      },
    ])
    prepareProgramOverlayExports(
      { segments: [segment(['a']), segment(['b'])] },
      { width: 1080, height: 1920 },
      registry,
      {},
      2,
    )
    // One static raster per overlay: which instant it was prepared at must not
    // be an input, or the export depends on segment order.
    expect(seen).toEqual([0, 0])
  })

  it('reports a pending overlay once, not once per segment', () => {
    const registry = createOverlayRegistry([renderer(['sticker'], () => ({ status: 'pending' }))])
    const plan = prepareProgramOverlayExports(
      { segments: [segment(['a']), segment(['a']), segment(['a'])] },
      { width: 1080, height: 1920 },
      registry,
      {},
      1,
    )
    expect(plan.pending).toEqual(['a'])
  })
})

/**
 * Nothing is staged until the whole batch is known to be exportable.
 *
 * One pass that stages as it goes writes sidecars for the overlays it reaches
 * before the one that refuses. They are released afterwards, so nothing leaks —
 * but they were rasterised, encoded and written for an export that was never
 * going to happen, and *whether any were written* depended on the order the
 * segments happened to name the overlays in.
 */
describe('preflight before staging', () => {
  /** A renderer that records every stage, so the count is the assertion. */
  const renderer = (
    answers: Record<string, 'ready' | 'pending' | { reason: string }>,
  ) => {
    const staged: string[] = []
    let revision = 1
    const r: OverlayRenderer & { staged: string[]; bump(): void } = {
      types: ['text'],
      revision,
      staged,
      bump() {
        revision += 1
        ;(r as { revision: number }).revision = revision
      },
      measure(overlayId: string) {
        const a = answers[overlayId]
        if (a === 'pending') return { status: 'pending' } as never
        if (a && a !== 'ready') return { status: 'invalid', reason: a.reason } as never
        return { status: 'ready', size: { width: 300, height: 120 } } as never
      },
      draw() {},
      prepareExport(overlayId: string): OverlayExportPreparation {
        staged.push(overlayId)
        return { status: 'ready', resource: resource({ overlayId, resourceId: overlayId }) }
      },
    } as never
    return r
  }

  const program = (ids: string[]) => ({
    segments: ids.map((id) => ({
      commands: [{ op: 'overlay', overlayId: id, resourceId: id, kind: 'text', matrix: [1, 0, 0, 1, 0, 0], opacity: 1, z: 0 }],
    })),
  })

  const SIZE = { width: 1080, height: 1920 }

  it('stages nothing when a later overlay is pending', () => {
    // The ready sibling comes first, so a stage-as-you-go pass would have
    // written its sidecar before discovering the refusal.
    const r = renderer({ ready1: 'ready', late: 'pending' })
    const plan = prepareProgramOverlayExports(
      program(['ready1', 'late']) as never,
      SIZE,
      createOverlayRegistry([r]),
      { ready1: {}, late: {} },
      1,
    )
    expect(r.staged).toEqual([])
    expect(plan.resources).toEqual([])
    expect(plan.pending).toEqual(['late'])
  })

  it('stages nothing when a later overlay is invalid', () => {
    const r = renderer({ ready1: 'ready', bad: { reason: "font 'x' is unavailable" } })
    const plan = prepareProgramOverlayExports(
      program(['ready1', 'bad']) as never,
      SIZE,
      createOverlayRegistry([r]),
      { ready1: {}, bad: {} },
      1,
    )
    expect(r.staged).toEqual([])
    expect(plan.invalid.map((i) => i.reason)).toEqual(["font 'x' is unavailable"])
  })

  it('gives the same answer whichever end the refusal is at', () => {
    // Order dependence is the specific defect: it decided how many files were
    // written for an export that could not happen.
    const first = renderer({ bad: { reason: 'r' }, ready1: 'ready' })
    const last = renderer({ ready1: 'ready', bad: { reason: 'r' } })
    const planFirst = prepareProgramOverlayExports(
      program(['bad', 'ready1']) as never, SIZE, createOverlayRegistry([first]), {}, 1,
    )
    const planLast = prepareProgramOverlayExports(
      program(['ready1', 'bad']) as never, SIZE, createOverlayRegistry([last]), {}, 1,
    )
    expect(first.staged).toEqual([])
    expect(last.staged).toEqual([])
    expect(planFirst.invalid.map((i) => i.overlayId)).toEqual(planLast.invalid.map((i) => i.overlayId))
  })

  it('names every invalid overlay, deterministically', () => {
    const r = renderer({ a: { reason: 'ra' }, b: { reason: 'rb' }, c: 'ready' })
    const plan = prepareProgramOverlayExports(
      program(['a', 'b', 'c']) as never, SIZE, createOverlayRegistry([r]), {}, 1,
    )
    expect(plan.invalid.map((i) => `${i.overlayId}:${i.reason}`)).toEqual(['a:ra', 'b:rb'])
    expect(r.staged).toEqual([])
  })

  it('reports a terminal refusal as invalid even beside a pending one', () => {
    // Waiting for something that cannot resolve is advice that never comes good.
    const r = renderer({ slow: 'pending', gone: { reason: 'unavailable' } })
    const plan = prepareProgramOverlayExports(
      program(['slow', 'gone']) as never, SIZE, createOverlayRegistry([r]), {}, 1,
    )
    expect(plan.pending).toEqual(['slow'])
    expect(plan.invalid.map((i) => i.overlayId)).toEqual(['gone'])
  })

  it('stages each distinct overlay once across many segments', () => {
    const r = renderer({ a: 'ready', b: 'ready' })
    const many = {
      segments: [
        ...program(['a']).segments,
        ...program(['a']).segments,
        ...program(['b']).segments,
        ...program(['a']).segments,
      ],
    }
    const plan = prepareProgramOverlayExports(
      many as never, SIZE, createOverlayRegistry([r]), {}, 1,
    )
    expect(r.staged).toEqual(['a', 'b'])
    expect(plan.resources).toHaveLength(2)
  })

  it('releases the batch and refuses if the overlays change while staging', () => {
    /*
      A font arriving mid-staging replaces prepared entries, so a batch could
      carry one overlay rasterised before the change and another after it —
      each valid, the pair inconsistent.
    */
    const released: string[] = []
    const r = renderer({ a: 'ready', b: 'ready' })
    const bumpOnFirst = r.prepareExport!.bind(r)
    ;(r as { prepareExport: unknown }).prepareExport = (id: string, res: unknown, ctx: unknown) => {
      const out = bumpOnFirst(id as never, res as never, ctx as never)
      if (id === 'a') r.bump()
      return out
    }
    const plan = prepareProgramOverlayExports(
      program(['a', 'b']) as never,
      SIZE,
      createOverlayRegistry([r]),
      {},
      1,
      (file) => released.push(file),
    )
    expect(plan.resources).toEqual([])
    expect(plan.invalid.map((i) => i.reason)).toEqual([
      'the overlays changed while the export was preparing; nothing was kept',
    ])
    expect(released).toHaveLength(2)
  })
})
