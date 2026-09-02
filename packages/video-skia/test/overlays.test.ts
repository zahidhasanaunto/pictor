import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createVideoProject, type VideoOverlay, type VideoProject } from '@pictor/video-core'
import type { SkCanvas, SkImage } from '@shopify/react-native-skia'
import { composeVideoFrame } from '../src/composeFrame'
import {
  createOverlayMeasurementCache,
  createOverlayRegistry,
  duplicateOverlayTypes,
  isDrawableSize,
  rendererForType,
  revisionOf,
  type OverlayMeasurement,
  type OverlayRenderer,
} from '../src/overlays'

/**
 * The overlay boundary, under test with a renderer that has no content of its
 * own.
 *
 * A synthetic renderer is the point rather than a shortcut: everything asserted
 * here is about *the boundary* — who measures, in what units, when, how often,
 * and what happens when it cannot. A text renderer would drag font loading and
 * shaping into tests that are supposed to be about the contract, and would make
 * the first failure ambiguous between the two.
 */

type Call = { op: string; args: unknown[] }

function fakeCanvas(): { canvas: SkCanvas; calls: Call[] } {
  const calls: Call[] = []
  let depth = 0
  const record =
    (op: string) =>
    (...args: unknown[]) => {
      calls.push({ op, args })
      return undefined
    }
  const canvas = {
    save: () => {
      depth += 1
      calls.push({ op: 'save', args: [] })
      return depth
    },
    saveLayer: (...args: unknown[]) => {
      depth += 1
      calls.push({ op: 'saveLayer', args })
      return depth
    },
    restoreToCount: (count: number) => {
      calls.push({ op: 'restoreToCount', args: [count] })
      depth = count - 1
    },
    restore: record('restore'),
    translate: record('translate'),
    scale: record('scale'),
    rotate: record('rotate'),
    drawImageRectOptions: record('drawImageRectOptions'),
    drawColor: record('drawColor'),
    drawRect: record('drawRect'),
  } as unknown as SkCanvas
  return { canvas, calls }
}

const fakeImage = (): SkImage =>
  ({ width: () => 1920, height: () => 1080 }) as unknown as SkImage

const fakePaint = () => ({ getAlphaf: () => 1, setAlphaf: () => {}, copy: () => fakePaint() })

const clip = (id: string, durationUs: number) => ({
  id,
  kind: 'video' as const,
  source: `file:///${id}.mp4`,
  metadata: { duration: durationUs },
  sourceIn: 0,
  sourceOut: durationUs,
  speed: 1,
  transform: { x: 0.5, y: 0.5, scale: 1, rotation: 0 },
  opacity: 1,
})

const overlay = (over: Partial<VideoOverlay> = {}): VideoOverlay => ({
  id: 'o1',
  type: 'synthetic',
  start: 0,
  duration: 10_000_000,
  transform: { x: 0.5, y: 0.5, scale: 1, rotation: 0 },
  opacity: 1,
  data: { note: 'never read by video-skia' },
  ...over,
})

const projectWith = (overlays: VideoOverlay[]): VideoProject => ({
  ...createVideoProject(),
  clips: [clip('a', 10_000_000), clip('b', 10_000_000)],
  overlays,
})

/** Deterministic, synchronous, content-free. Records what it was asked. */
function synthetic(
  answer: OverlayMeasurement = { status: 'ready', size: { width: 200, height: 100 } },
  types: readonly string[] = ['synthetic'],
) {
  const r = {
    types,
    measures: 0,
    draws: 0,
    lastSize: null as { width: number; height: number } | null,
    lastContext: null as { projectSize: { width: number; height: number }; timeUs: number } | null,
    measure: (_o: VideoOverlay, context: never) => {
      r.measures += 1
      r.lastContext = context
      return answer
    },
    draw: (canvas: SkCanvas, _o: VideoOverlay, size: never) => {
      r.draws += 1
      r.lastSize = size
      ;(canvas as unknown as { drawRect: (s: unknown) => void }).drawRect(size)
    },
  }
  return r as unknown as OverlayRenderer & typeof r
}

const PROJECT_SIZE = { width: 1080, height: 1920 }

function compose(
  over: Partial<Parameters<typeof composeVideoFrame>[1]> = {},
  renderers: OverlayRenderer[] | null = null,
) {
  const { canvas, calls } = fakeCanvas()
  const outcome = composeVideoFrame(canvas, {
    project: projectWith([overlay()]),
    timeUs: 0,
    width: 270,
    height: 480,
    projectSize: PROJECT_SIZE,
    source: { image: fakeImage(), transform: [{ scaleX: 1 }], windowIndex: 0 },
    makePaint: () => fakePaint() as never,
    overlays: renderers ? createOverlayRegistry(renderers) : undefined,
    ...over,
  })
  return { outcome, calls, ops: calls.map((c) => c.op) }
}

describe('type ownership is exclusive and registration fails otherwise', () => {
  it('refuses two renderers claiming one type', () => {
    expect(() => createOverlayRegistry([synthetic(), synthetic()])).toThrow(/more than one/)
  })

  it('names every duplicated type, not just the first', () => {
    const a = synthetic(undefined, ['text', 'badge', 'sticker'])
    const b = synthetic(undefined, ['badge', 'sticker'])
    expect(duplicateOverlayTypes([a, b])).toEqual(['badge', 'sticker'])
  })

  it('allows renderers with disjoint claims', () => {
    const registry = createOverlayRegistry([
      synthetic(undefined, ['text']),
      synthetic(undefined, ['badge']),
    ])
    expect(rendererForType(registry, 'text')).not.toBeNull()
    expect(rendererForType(registry, 'badge')).not.toBeNull()
    expect(rendererForType(registry, 'sticker')).toBeNull()
    expect(registry.duplicates).toEqual([])
  })

  it('resolves the same renderer whatever order the array is in', () => {
    // "First wins" would make the drawn result depend on an import list.
    const text = synthetic(undefined, ['text'])
    const badge = synthetic(undefined, ['badge'])
    expect(rendererForType(createOverlayRegistry([text, badge]), 'text')).toBe(
      rendererForType(createOverlayRegistry([badge, text]), 'text'),
    )
  })

  it('reports a hand-assembled registry with duplicates rather than choosing', () => {
    const bad = { duplicates: ['synthetic'], renderers: [synthetic()] }
    expect(compose({ overlays: bad as never }).outcome).toBe('overlay-duplicate')
  })
})

describe('an overlay nobody claims is reported, not dropped', () => {
  it('says so when no registry was given at all', () => {
    expect(compose().outcome).toBe('overlay-unknown')
  })

  it('says so when the registry claims other types', () => {
    expect(compose({}, [synthetic(undefined, ['text'])]).outcome).toBe('overlay-unknown')
  })

  it('still composes the clip beneath it', () => {
    // Reporting the overlay must not cost the frame.
    expect(compose().ops).toContain('drawImageRectOptions')
  })

  it('leaves a project with no overlays entirely alone', () => {
    const { outcome, ops } = compose({ project: projectWith([]) })
    expect(outcome).toBe('drawn')
    expect(ops).toEqual(['save', 'scale', 'drawImageRectOptions', 'restoreToCount'])
  })
})

describe('measurement decides the box, in project units', () => {
  it('measures before it draws', () => {
    const r = synthetic()
    compose({}, [r])
    expect(r.measures).toBe(1)
    expect(r.draws).toBe(1)
  })

  it('hands the renderer the project size, never the output size', () => {
    // The property that makes preview and export wrap identically.
    const r = synthetic()
    compose({ width: 270, height: 480 }, [r])
    expect(r.lastContext!.projectSize).toEqual(PROJECT_SIZE)
  })

  it('gives the same layout at every output resolution', () => {
    const small = synthetic()
    const large = synthetic()
    compose({ width: 270, height: 480 }, [small])
    compose({ width: 2160, height: 3840 }, [large])
    expect(small.lastSize).toEqual(large.lastSize)
    expect(small.lastContext!.projectSize).toEqual(large.lastContext!.projectSize)
  })

  it('draws into the measured box, in local coordinates', () => {
    const r = synthetic({ status: 'ready', size: { width: 300, height: 120 } })
    compose({}, [r])
    expect(r.lastSize).toEqual({ width: 300, height: 120 })
  })

  it('passes the timeline instant through', () => {
    const r = synthetic()
    compose({ timeUs: 4_000_000 }, [r])
    expect(r.lastContext!.timeUs).toBe(4_000_000)
  })

  it('scales project space to the output exactly once', () => {
    const { calls } = compose({ width: 270, height: 480 }, [synthetic()])
    const scales = calls.filter((c) => c.op === 'scale').map((c) => c.args)
    expect(scales).toContainEqual([270 / 1080, 480 / 1920])
  })
})

describe('a measurement that cannot be used', () => {
  const cases: Array<[string, OverlayMeasurement]> = [
    ['pending', { status: 'pending' }],
    ['invalid', { status: 'invalid', reason: 'no font' }],
    ['zero width', { status: 'ready', size: { width: 0, height: 10 } }],
    ['zero height', { status: 'ready', size: { width: 10, height: 0 } }],
    ['negative', { status: 'ready', size: { width: -5, height: 10 } }],
    ['infinite', { status: 'ready', size: { width: Number.POSITIVE_INFINITY, height: 10 } }],
    ['NaN', { status: 'ready', size: { width: Number.NaN, height: 10 } }],
  ]
  for (const [name, answer] of cases) {
    it(`reports ${name} and draws nothing of it`, () => {
      const r = synthetic(answer)
      const { outcome, ops } = compose({}, [r])
      expect(outcome).toBe(name === 'pending' ? 'overlay-pending' : 'overlay-invalid')
      expect(r.draws).toBe(0)
      // The clip is still there.
      expect(ops).toContain('drawImageRectOptions')
    })
  }

  it('rejects an undrawable size directly', () => {
    expect(isDrawableSize({ width: 1, height: 1 })).toBe(true)
    expect(isDrawableSize({ width: 0, height: 1 })).toBe(false)
    expect(isDrawableSize({ width: 1, height: -1 })).toBe(false)
    expect(isDrawableSize({ width: Number.NaN, height: 1 })).toBe(false)
    expect(isDrawableSize(undefined)).toBe(false)
  })

  it('ranks pending above unknown, because pending will arrive', () => {
    // Two overlays, one that will resolve and one that never will. A caller
    // that waits should be told to wait.
    const project = projectWith([
      overlay({ id: 'o1', type: 'synthetic' }),
      overlay({ id: 'o2', type: 'nobody-claims-this' }),
    ])
    const outcome = compose({ project }, [synthetic({ status: 'pending' })]).outcome
    expect(outcome).toBe('overlay-pending')
  })
})

describe('a renderer that throws cannot take the frame down', () => {
  it('reports the failure and keeps the rest of the composition', () => {
    const r = synthetic()
    r.draw = () => {
      throw new Error('host renderer blew up')
    }
    const { outcome, ops } = compose({}, [r as unknown as OverlayRenderer])
    expect(outcome).toBe('overlay-failed')
    expect(ops).toContain('drawImageRectOptions')
  })
})

describe('placement is the composition, never the renderer', () => {
  it('places the overlay from normalized coordinates in project space', () => {
    const r = synthetic({ status: 'ready', size: { width: 200, height: 100 } })
    const { calls } = compose(
      { project: projectWith([overlay({ transform: { x: 0.25, y: 0.75, scale: 1, rotation: 0 } })]) },
      [r],
    )
    const translates = calls.filter((c) => c.op === 'translate').map((c) => c.args)
    expect(translates).toContainEqual([1080 * 0.25, 1920 * 0.75])
    // and back by half the measured box, in project units
    expect(translates).toContainEqual([-100, -50])
  })

  it('rotates, scales and flips the overlay the way it does a clip', () => {
    const { calls } = compose(
      {
        project: projectWith([
          overlay({ transform: { x: 0.5, y: 0.5, scale: 2, rotation: Math.PI / 2, flipX: true } }),
        ]),
      },
      [synthetic()],
    )
    const rotates = calls.filter((c) => c.op === 'rotate')
    const rotate = rotates[rotates.length - 1]!
    expect(rotate.args[0]).toBeCloseTo(90, 9)
    expect(calls.filter((c) => c.op === 'scale').map((c) => c.args)).toContainEqual([-2, 2])
  })

  it('wraps a translucent overlay in a layer rather than trusting the renderer', () => {
    // Opacity must apply to everything the renderer draws, not to whichever
    // call it chose to honour.
    const { ops } = compose(
      { project: projectWith([overlay({ opacity: 0.5 })]) },
      [synthetic()],
    )
    expect(ops).toContain('saveLayer')
  })

  it('draws no layer at full opacity', () => {
    expect(compose({}, [synthetic()]).ops).not.toContain('saveLayer')
  })

  it('skips a fully transparent overlay without asking the renderer to draw', () => {
    const r = synthetic()
    const { outcome } = compose({ project: projectWith([overlay({ opacity: 0 })]) }, [r])
    expect(r.draws).toBe(0)
    expect(outcome).toBe('drawn')
  })

  it('restores the canvas it was given', () => {
    const { ops } = compose({}, [synthetic()])
    expect(ops[ops.length - 1]).toBe('restoreToCount')
  })
})

describe('measurements are cached, so text is not laid out per frame', () => {
  it('measures once across many frames of the same overlay', () => {
    const r = synthetic()
    const cache = createOverlayMeasurementCache()
    const project = projectWith([overlay()])
    const registry = createOverlayRegistry([r])
    for (let i = 0; i < 30; i += 1) {
      compose({ project, timeUs: i * 33_000, overlayCache: cache, overlays: registry })
    }
    expect(r.measures).toBe(1)
    expect(r.draws).toBe(30)
  })

  it('measures again when the project size changes', () => {
    const r = synthetic()
    const cache = createOverlayMeasurementCache()
    const project = projectWith([overlay()])
    const registry = createOverlayRegistry([r])
    compose({ project, overlayCache: cache, overlays: registry })
    compose({
      project,
      overlayCache: cache,
      overlays: registry,
      projectSize: { width: 720, height: 1280 },
    })
    expect(r.measures).toBe(2)
  })

  it('measures again when the overlay is edited', () => {
    // The store hands out a new object for every edit, so identity is enough
    // and nothing has to read `data` to notice.
    const r = synthetic()
    const cache = createOverlayMeasurementCache()
    const registry = createOverlayRegistry([r])
    compose({ project: projectWith([overlay()]), overlayCache: cache, overlays: registry })
    compose({ project: projectWith([overlay()]), overlayCache: cache, overlays: registry })
    expect(r.measures).toBe(2)
  })

  it('measures again when a different renderer claims the type', () => {
    const cache = createOverlayMeasurementCache()
    const project = projectWith([overlay()])
    const first = synthetic()
    const second = synthetic()
    compose({ project, overlayCache: cache, overlays: createOverlayRegistry([first]) })
    compose({ project, overlayCache: cache, overlays: createOverlayRegistry([second]) })
    expect(first.measures).toBe(1)
    expect(second.measures).toBe(1)
  })

  it('never caches pending, so a font that finishes loading is asked again', () => {
    const cache = createOverlayMeasurementCache()
    const project = projectWith([overlay()])
    let answer: OverlayMeasurement = { status: 'pending' }
    const r = synthetic()
    r.measure = () => {
      r.measures += 1
      return answer
    }
    const registry = createOverlayRegistry([r as unknown as OverlayRenderer])
    expect(compose({ project, overlayCache: cache, overlays: registry }).outcome).toBe(
      'overlay-pending',
    )
    answer = { status: 'ready', size: { width: 10, height: 10 } }
    expect(compose({ project, overlayCache: cache, overlays: registry }).outcome).toBe('drawn')
    expect(cache.entries.size).toBe(1)
  })

  it('holds one entry per live overlay rather than growing per frame', () => {
    const cache = createOverlayMeasurementCache()
    const r = synthetic()
    const registry = createOverlayRegistry([r])
    const project = projectWith([overlay({ id: 'o1' }), overlay({ id: 'o2', type: 'synthetic' })])
    for (let i = 0; i < 50; i += 1) {
      compose({ project, timeUs: i * 1000, overlayCache: cache, overlays: registry })
    }
    expect(cache.entries.size).toBe(2)
  })
})

describe('overlays follow the playhead, including across a seam', () => {
  const spanning = () =>
    projectWith([
      overlay({ id: 'early', start: 0, duration: 10_000_000 }),
      overlay({ id: 'late', start: 10_000_000, duration: 10_000_000 }),
    ])

  const drawnIds = (timeUs: number, windowIndex: number) => {
    const seen: string[] = []
    const r = synthetic()
    r.draw = (_c, o) => {
      seen.push(o.id)
    }
    compose(
      {
        project: spanning(),
        timeUs,
        source: { image: fakeImage(), transform: [{ scaleX: 1 }], windowIndex },
      },
      [r as unknown as OverlayRenderer],
    )
    return seen
  }

  it('draws only the overlay whose span contains the instant', () => {
    expect(drawnIds(0, 0)).toEqual(['early'])
    expect(drawnIds(9_999_999, 0)).toEqual(['early'])
    expect(drawnIds(10_000_000, 1)).toEqual(['late'])
    expect(drawnIds(10_000_001, 1)).toEqual(['late'])
  })

  it('hands over at the seam without both or neither claiming it', () => {
    // The half-open rule, at the exact microsecond it matters.
    expect(drawnIds(9_999_999, 0)).toHaveLength(1)
    expect(drawnIds(10_000_000, 1)).toHaveLength(1)
  })

  it('draws nothing of an overlay that has ended', () => {
    expect(drawnIds(19_999_999, 1)).toEqual(['late'])
  })

  it('never draws an overlay when the frame came from the wrong window', () => {
    // A refused frame composes nothing at all, overlays included — otherwise a
    // seam would show the next clip's overlay over the previous clip's picture.
    const r = synthetic()
    const outcome = compose(
      {
        project: spanning(),
        timeUs: 10_000_001,
        source: { image: fakeImage(), transform: [{ scaleX: 1 }], windowIndex: 0 },
      },
      [r],
    ).outcome
    expect(outcome).toBe('mismatch')
    expect(r.draws).toBe(0)
  })
})

describe('the boundary holds', () => {
  const code = readFileSync(join(__dirname, '..', 'src', 'composeFrame.ts'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1')

  it('never inspects overlay data', () => {
    // The whole reason the contract is injected: `data` is an opaque JsonValue
    // and this package cannot know what any host put in it.
    expect(code).not.toMatch(/\.data\b/)
  })

  it('never branches on an overlay type', () => {
    for (const type of ['text', 'image', 'sticker']) {
      expect(code, type).not.toContain(`'${type}'`)
    }
  })

  it('reads the type only to look up a renderer', () => {
    const uses = code.match(/overlay\.type\b/g) ?? []
    expect(uses).toHaveLength(1)
    expect(code).toMatch(/rendererForType\(registry, overlay\.type\)/)
  })

  it('does not decode anything of its own for an overlay', () => {
    // Video overlays are explicitly out of this slice: they reintroduce frame
    // identity one level down and nothing here addresses that.
    expect(code).not.toMatch(/decode|Decoder|async|await/)
  })
})

describe('a renderer whose resources changed is measured again', () => {
  it('discards a measurement taken at an older revision', () => {
    // The case nothing else in the key can see: the overlay is the same object,
    // the project size is the same, the renderer is the same instance — and the
    // font it measured with has been replaced by the real one.
    const cache = createOverlayMeasurementCache()
    const project = projectWith([overlay()])
    const r = synthetic() as OverlayRenderer & { revision: number; measures: number }
    r.revision = 0
    const registry = createOverlayRegistry([r])
    compose({ project, overlayCache: cache, overlays: registry })
    compose({ project, overlayCache: cache, overlays: registry })
    expect(r.measures).toBe(1)
    r.revision = 1
    compose({ project, overlayCache: cache, overlays: registry })
    expect(r.measures).toBe(2)
  })

  it('treats a renderer with no revision as revision zero', () => {
    const cache = createOverlayMeasurementCache()
    const project = projectWith([overlay()])
    const r = synthetic()
    const registry = createOverlayRegistry([r])
    compose({ project, overlayCache: cache, overlays: registry })
    compose({ project, overlayCache: cache, overlays: registry })
    expect(r.measures).toBe(1)
  })

  it('does not grow the cache when the revision moves', () => {
    const cache = createOverlayMeasurementCache()
    const project = projectWith([overlay()])
    const r = synthetic() as OverlayRenderer & { revision: number }
    r.revision = 0
    const registry = createOverlayRegistry([r])
    for (let i = 0; i < 5; i += 1) {
      r.revision = i
      compose({ project, overlayCache: cache, overlays: registry })
    }
    expect(cache.entries.size).toBe(1)
  })
})

describe('the measurement cache is keyed by id and replaced on edits', () => {
  const editable = (marker: number) =>
    overlay({ id: 'edited', data: { marker } as never })

  it('re-measures an overlay edited under the same id', () => {
    const r = synthetic()
    const cache = createOverlayMeasurementCache()
    const registry = createOverlayRegistry([r])
    compose({ project: projectWith([editable(1)]), overlayCache: cache, overlays: registry })
    compose({ project: projectWith([editable(2)]), overlayCache: cache, overlays: registry })
    expect(r.measures).toBe(2)
  })

  it('replaces the entry rather than adding one beside it', () => {
    // Keyed by object, an edit left the old entry in the map with nothing able
    // to enumerate it. Keyed by id, there is only ever one.
    const cache = createOverlayMeasurementCache()
    const registry = createOverlayRegistry([synthetic()])
    for (let i = 0; i < 20; i += 1) {
      compose({ project: projectWith([editable(i)]), overlayCache: cache, overlays: registry })
    }
    expect(cache.entries.size).toBe(1)
  })

  it('still serves the cache when the very same object comes back', () => {
    const r = synthetic()
    const cache = createOverlayMeasurementCache()
    const registry = createOverlayRegistry([r])
    const project = projectWith([editable(1)])
    for (let i = 0; i < 10; i += 1) compose({ project, overlayCache: cache, overlays: registry })
    expect(r.measures).toBe(1)
  })
})

describe('entries are pruned against the live project, once per edit', () => {
  it('drops overlays the project no longer has', () => {
    const cache = createOverlayMeasurementCache()
    const registry = createOverlayRegistry([synthetic()])
    const a = overlay({ id: 'a' })
    const b = overlay({ id: 'b', start: 0, duration: 10_000_000 })
    compose({ project: projectWith([a, b]), overlayCache: cache, overlays: registry })
    expect(cache.entries.size).toBe(2)
    compose({ project: projectWith([a]), overlayCache: cache, overlays: registry })
    expect(cache.entries.size).toBe(1)
    expect(cache.entries.has('a')).toBe(true)
  })

  it('keeps a measurement for an overlay that is merely off screen', () => {
    // Pruning against the *active* overlays would throw this away and remeasure
    // it at every span boundary.
    const cache = createOverlayMeasurementCache()
    const registry = createOverlayRegistry([synthetic()])
    const early = overlay({ id: 'early', start: 0, duration: 5_000_000 })
    const late = overlay({ id: 'late', start: 5_000_000, duration: 5_000_000 })
    const project = projectWith([early, late])
    compose({ project, timeUs: 0, overlayCache: cache, overlays: registry })
    compose({ project, timeUs: 6_000_000, overlayCache: cache, overlays: registry })
    expect(cache.entries.has('early')).toBe(true)
  })

  it('walks the entries only when the project reference moves', () => {
    const cache = createOverlayMeasurementCache()
    const registry = createOverlayRegistry([synthetic()])
    const project = projectWith([overlay()])
    compose({ project, overlayCache: cache, overlays: registry })
    const seen = cache.project
    for (let i = 0; i < 30; i += 1) {
      compose({ project, timeUs: i * 1000, overlayCache: cache, overlays: registry })
    }
    // Unchanged marker means the prune short-circuited on every one of them.
    expect(cache.project).toBe(seen)
  })

  it('stays bounded across repeated add, edit and delete cycles', () => {
    const cache = createOverlayMeasurementCache()
    const registry = createOverlayRegistry([synthetic()])
    for (let i = 0; i < 25; i += 1) {
      compose({
        project: projectWith([overlay({ id: 'kept', data: { i } as never }), overlay({ id: `tmp${i}` })]),
        overlayCache: cache,
        overlays: registry,
      })
    }
    expect(cache.entries.size).toBe(2)
  })
})

describe('the revision both runtimes read', () => {
  it('accepts a plain number', () => {
    const cache = createOverlayMeasurementCache()
    const r = synthetic() as OverlayRenderer & { revision: number; measures: number }
    r.revision = 3
    const registry = createOverlayRegistry([r])
    const project = projectWith([overlay()])
    compose({ project, overlayCache: cache, overlays: registry })
    compose({ project, overlayCache: cache, overlays: registry })
    expect(r.measures).toBe(1)
  })

  it('accepts a shared value and follows it', () => {
    // The shape a renderer must use for a revision that actually moves.
    const cache = createOverlayMeasurementCache()
    const shared = { value: 0 }
    const r = synthetic() as OverlayRenderer & { revision: { value: number }; measures: number }
    r.revision = shared
    const registry = createOverlayRegistry([r])
    const project = projectWith([overlay()])
    compose({ project, overlayCache: cache, overlays: registry })
    compose({ project, overlayCache: cache, overlays: registry })
    expect(r.measures).toBe(1)
    shared.value = 1
    compose({ project, overlayCache: cache, overlays: registry })
    expect(r.measures).toBe(2)
  })

  it('reads it the same way wherever it is read from', () => {
    expect(revisionOf({ types: [] } as never)).toBe(0)
    expect(revisionOf({ types: [], revision: 7 } as never)).toBe(7)
    expect(revisionOf({ types: [], revision: { value: 9 } } as never)).toBe(9)
  })
})
