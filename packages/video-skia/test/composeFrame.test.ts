import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createVideoProject, resolveVideoScene } from '@pictor-sdk/video-core'
import type { VideoClip, VideoOverlay, VideoProject, VideoScene } from '@pictor-sdk/video-core'
import type { SkCanvas, SkImage } from '@shopify/react-native-skia'
import {
  applySceneMatrix,
  colorFromHex,
  composeVideoFrame,
  isIdentitySceneMatrix,
  type VideoFrameRequest,
} from '../src/composeFrame'
import { createOverlayMeasurementCache, createOverlayRegistry } from '../src/overlays'
import type { OverlayRenderer } from '../src/overlays'

/**
 * `composeVideoFrame` as an **interpreter**.
 *
 * It receives a scene something else resolved and executes it. Everything about
 * *which* clip, *where*, *how opaque* and *in what order* is settled by
 * `resolveVideoScene` and asserted in `@pictor-sdk/video-core`; what is asserted
 * here is that this executes the result faithfully and decides nothing.
 *
 * The scenes below are produced by the real resolver rather than hand-written,
 * so a test cannot accidentally assert against a scene the resolver would never
 * emit.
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
    concat: record('concat'),
    drawImageRectOptions: record('drawImageRectOptions'),
    drawColor: record('drawColor'),
    drawRect: record('drawRect'),
  } as unknown as SkCanvas
  return { canvas, calls }
}

const fakeImage = (w = 1920, h = 1080): SkImage =>
  ({ width: () => w, height: () => h }) as unknown as SkImage

const fakePaint = () => {
  const self = { alpha: 1, getAlphaf: () => self.alpha, setAlphaf: (a: number) => { self.alpha = a }, copy: () => fakePaint() }
  return self
}

const clip = (id: string, durationUs: number, over: Partial<VideoClip> = {}): VideoClip => ({
  id,
  kind: 'video',
  source: `file:///${id}.mp4`,
  metadata: { duration: durationUs },
  sourceIn: 0,
  sourceOut: durationUs,
  speed: 1,
  transform: { x: 0.5, y: 0.5, scale: 1, rotation: 0 },
  opacity: 1,
  ...over,
})

const overlay = (id: string, over: Partial<VideoOverlay> = {}): VideoOverlay => ({
  id,
  type: 'synthetic',
  start: 0,
  duration: 20_000_000,
  transform: { x: 0.5, y: 0.5, scale: 1, rotation: 0 },
  opacity: 1,
  data: { note: 'opaque' },
  ...over,
})

const projectOf = (clips: VideoClip[], overlays: VideoOverlay[] = []): VideoProject => ({
  ...createVideoProject(),
  clips,
  overlays,
})

const twoClips = () => projectOf([clip('a', 10_000_000), clip('b', 10_000_000)])

function synthetic(
  answer = { status: 'ready' as const, size: { width: 200, height: 100 } },
  types: readonly string[] = ['synthetic'],
) {
  const r = {
    types,
    measures: 0,
    draws: 0,
    lastId: '',
    lastResource: null as unknown,
    lastSize: null as { width: number; height: number } | null,
    measure: (_id: string, _res: unknown) => {
      r.measures += 1
      return answer
    },
    draw: (canvas: SkCanvas, id: string, resource: unknown, size: never) => {
      r.draws += 1
      r.lastId = id
      r.lastResource = resource
      r.lastSize = size
      ;(canvas as unknown as { drawRect: (s: unknown) => void }).drawRect(size)
    },
  }
  return r as unknown as OverlayRenderer & typeof r
}

/** Compose a scene the real resolver produced. */
function compose(
  opts: {
    project?: VideoProject
    timeUs?: number
    scene?: VideoScene
    windowIndex?: number
    clipId?: string
    image?: SkImage | null
    overlayResources?: Record<string, unknown>
    renderers?: OverlayRenderer[] | null
    width?: number
    height?: number
    extra?: Partial<VideoFrameRequest>
  } = {},
) {
  const project = opts.project ?? twoClips()
  const timeUs = opts.timeUs ?? 0
  const scene = opts.scene ?? resolveVideoScene(project, timeUs)
  const videoCommand = scene.commands.find((c) => c.op === 'video')
  const { canvas, calls } = fakeCanvas()
  const outcome = composeVideoFrame(canvas, {
    scene,
    resources: {
      video:
        opts.image === null
          ? null
          : {
              image: opts.image ?? fakeImage(),
              transform: [{ scaleX: 1 }],
              windowIndex:
                opts.windowIndex ??
                (videoCommand && videoCommand.op === 'video' ? videoCommand.windowIndex : -1),
              clipId:
                opts.clipId ??
                (videoCommand && videoCommand.op === 'video' ? videoCommand.clipId : ''),
            },
      overlays: opts.overlayResources ?? {},
    },
    width: opts.width ?? 270,
    height: opts.height ?? 480,
    makePaint: () => fakePaint() as never,
    overlays: opts.renderers ? createOverlayRegistry(opts.renderers) : undefined,
    ...opts.extra,
  })
  return { outcome, calls, ops: calls.map((c) => c.op), scene }
}

describe('the interpreter executes, and decides nothing', () => {
  it('clears before it draws, always', () => {
    const { ops } = compose()
    expect(ops[0]).toBe('drawColor')
    expect(ops.indexOf('drawColor')).toBeLessThan(ops.indexOf('drawImageRectOptions'))
  })

  it('clears even when there is no clip', () => {
    const { ops, outcome } = compose({ project: projectOf([]) })
    expect(ops).toEqual(['drawColor'])
    expect(outcome).toBe('drawn')
  })

  it('draws the video the scene named', () => {
    expect(compose().outcome).toBe('drawn')
  })

  it('refuses a zero-sized output', () => {
    expect(compose({ width: 0 }).outcome).toBe('empty')
    expect(compose({ height: 0 }).outcome).toBe('empty')
  })

  it('turns the clear colour into a float colour', () => {
    const c = colorFromHex('#ff102030') as unknown as Float32Array
    expect(c[0]).toBeCloseTo(0x10 / 255, 6)
    expect(c[1]).toBeCloseTo(0x20 / 255, 6)
    expect(c[2]).toBeCloseTo(0x30 / 255, 6)
    expect(c[3]).toBeCloseTo(1, 6)
  })
})

describe('the video resource must match both identities', () => {
  it('draws when the clip and the window both match', () => {
    expect(compose({ timeUs: 0, windowIndex: 0, clipId: 'a' }).outcome).toBe('drawn')
  })

  it('refuses a frame from the wrong window', () => {
    expect(compose({ timeUs: 0, windowIndex: 1, clipId: 'a' }).outcome).toBe('mismatch')
  })

  it('refuses a frame from the wrong clip even when the window matches', () => {
    // Two ways to be stale, and a check on only one of them would let the other
    // through — the seam case where a window index is reused.
    expect(compose({ timeUs: 0, windowIndex: 0, clipId: 'b' }).outcome).toBe('mismatch')
  })

  it('draws nothing at all when it refuses', () => {
    const { ops } = compose({ timeUs: 0, windowIndex: 1 })
    expect(ops).not.toContain('drawImageRectOptions')
  })

  it('still clears before refusing, so the frame is never a stale composite', () => {
    expect(compose({ timeUs: 0, windowIndex: 1 }).ops).toContain('drawColor')
  })

  it('says the frame is missing rather than mismatched when there is none', () => {
    expect(compose({ image: null }).outcome).toBe('missing-video')
  })

  it('draws unverified when the decoder can say neither', () => {
    expect(compose({ windowIndex: -1, clipId: '' }).outcome).toBe('unverified')
  })

  it('follows the scene across a seam without asking the timeline', () => {
    expect(compose({ timeUs: 9_999_999, windowIndex: 0, clipId: 'a' }).outcome).toBe('drawn')
    expect(compose({ timeUs: 10_000_000, windowIndex: 1, clipId: 'b' }).outcome).toBe('drawn')
    expect(compose({ timeUs: 10_000_000, windowIndex: 0, clipId: 'a' }).outcome).toBe('mismatch')
  })
})

describe('placement maps project space onto the surface, and nothing more', () => {
  it('emits no matrix ops for an identity placement', () => {
    const { ops } = compose()
    expect(ops).toEqual(['drawColor', 'save', 'scale', 'drawImageRectOptions', 'restoreToCount'])
  })

  it('recognises the identity matrix exactly', () => {
    expect(isIdentitySceneMatrix([1, 0, 0, 1, 0, 0])).toBe(true)
    expect(isIdentitySceneMatrix([1, 0, 0, 1, 1e-9, 0])).toBe(false)
  })

  it('converts project to output once, and never centres again', () => {
    const { canvas, calls } = fakeCanvas()
    // Matrix in project units on a 200x150 project, drawn into 400x300: the
    // output is twice the project, so the translation doubles and the linear
    // part is unchanged.
    applySceneMatrix(canvas, [2, 0, 0, 2, 50, -75], 400, 300, 200, 150)
    expect(calls[0]).toEqual({ op: 'translate', args: [100, -150] })
    expect(calls[1]!.args[0]).toEqual([2, 0, 0, 0, 2, 0, 0, 0, 1])
    // Two calls, not four: the centring pair is gone.
    expect(calls.map((c) => c.op)).toEqual(['translate', 'concat'])
  })

  it('conjugates the linear part when project and output differ in aspect', () => {
    const { canvas, calls } = fakeCanvas()
    // 200x150 project into a 400x150 output: x doubles, y does not.
    applySceneMatrix(canvas, [1, 3, 5, 1, 0, 0], 400, 150, 200, 150)
    // Off-diagonal terms carry the aspect so a rotation cannot shear.
    expect(calls[1]!.args[0]).toEqual([1, 10, 0, 1.5, 1, 0, 0, 0, 1])
  })

  it('places the same way at every output size', () => {
    // The property the whole normalized-scene design exists for.
    const moved = projectOf([
      clip('a', 10_000_000, { transform: { x: 0.25, y: 0.75, scale: 1, rotation: 0 } }),
    ])
    const small = compose({ project: moved, width: 270, height: 480 })
    const large = compose({ project: moved, width: 2160, height: 3840 })
    const rel = (r: { calls: Call[] }, w: number, h: number) =>
      r.calls
        .filter((c) => c.op === 'translate')
        .map((c) => [(c.args[0] as number) / w, (c.args[1] as number) / h])
    expect(rel(small, 270, 480)).toEqual(rel(large, 2160, 3840))
  })
})

describe('overlays resolve strictly by id, and opaquely', () => {
  const withOverlay = () => projectOf([clip('a', 20_000_000)], [overlay('o1')])

  it('hands the renderer the id and the resource, untouched', () => {
    const r = synthetic()
    const resource = { anything: 'the renderer understands' }
    compose({ project: withOverlay(), renderers: [r], overlayResources: { o1: resource } })
    expect(r.lastId).toBe('o1')
    expect(r.lastResource).toBe(resource)
  })

  it('reports a missing resource rather than skipping the overlay', () => {
    const r = synthetic()
    const { outcome } = compose({ project: withOverlay(), renderers: [r], overlayResources: {} })
    expect(outcome).toBe('overlay-missing')
    expect(r.draws).toBe(0)
  })

  it('reports an unclaimed kind', () => {
    const r = synthetic(undefined, ['something-else'])
    expect(
      compose({ project: withOverlay(), renderers: [r], overlayResources: { o1: {} } }).outcome,
    ).toBe('overlay-unknown')
  })

  it('reports no registry at all', () => {
    expect(compose({ project: withOverlay(), overlayResources: { o1: {} } }).outcome).toBe(
      'overlay-unknown',
    )
  })

  it('reports a pending measurement', () => {
    const r = synthetic({ status: 'pending' } as never)
    expect(
      compose({ project: withOverlay(), renderers: [r], overlayResources: { o1: {} } }).outcome,
    ).toBe('overlay-pending')
  })

  it('reports an undrawable measurement', () => {
    const r = synthetic({ status: 'ready', size: { width: 0, height: 5 } } as never)
    expect(
      compose({ project: withOverlay(), renderers: [r], overlayResources: { o1: {} } }).outcome,
    ).toBe('overlay-invalid')
  })

  it('survives a renderer that throws', () => {
    const r = synthetic()
    r.draw = () => {
      throw new Error('host code')
    }
    const { outcome, ops } = compose({
      project: withOverlay(),
      renderers: [r as unknown as OverlayRenderer],
      overlayResources: { o1: {} },
    })
    expect(outcome).toBe('overlay-failed')
    expect(ops).toContain('drawImageRectOptions')
  })

  it('draws overlays in the order the scene numbered them', () => {
    const seen: string[] = []
    const r = synthetic()
    r.draw = (_c, id) => {
      seen.push(id)
    }
    compose({
      project: projectOf([clip('a', 20_000_000)], [overlay('first'), overlay('second'), overlay('third')]),
      renderers: [r as unknown as OverlayRenderer],
      overlayResources: { first: {}, second: {}, third: {} },
    })
    expect(seen).toEqual(['first', 'second', 'third'])
  })

  it('wraps a translucent overlay in a layer', () => {
    const { ops } = compose({
      project: projectOf([clip('a', 20_000_000)], [overlay('o1', { opacity: 0.5 })]),
      renderers: [synthetic()],
      overlayResources: { o1: {} },
    })
    expect(ops).toContain('saveLayer')
  })
})

describe('measurement caching keys on the resource, not the id', () => {
  const project = () => projectOf([clip('a', 20_000_000)], [overlay('o1')])

  it('measures once while the resource is unchanged', () => {
    const r = synthetic()
    const cache = createOverlayMeasurementCache()
    const registry = createOverlayRegistry([r])
    const resource = {}
    const p = project()
    for (let i = 0; i < 20; i += 1) {
      compose({
        project: p,
        timeUs: i * 1000,
        renderers: null,
        overlayResources: { o1: resource },
        extra: { overlays: registry, overlayCache: cache },
      })
    }
    expect(r.measures).toBe(1)
  })

  it('re-measures when the resource is replaced under the same id', () => {
    // The whole reason identity is the key: an id says nothing changed and a
    // relaid paragraph says everything did.
    const r = synthetic()
    const cache = createOverlayMeasurementCache()
    const registry = createOverlayRegistry([r])
    const p = project()
    compose({ project: p, overlayResources: { o1: {} }, extra: { overlays: registry, overlayCache: cache } })
    compose({ project: p, overlayResources: { o1: {} }, extra: { overlays: registry, overlayCache: cache } })
    expect(r.measures).toBe(2)
  })

  it('re-measures when the renderer revision moves', () => {
    const cache = createOverlayMeasurementCache()
    const shared = { value: 0 }
    const r = synthetic() as OverlayRenderer & { revision: { value: number }; measures: number }
    r.revision = shared
    const registry = createOverlayRegistry([r])
    const p = project()
    const resource = {}
    compose({ project: p, overlayResources: { o1: resource }, extra: { overlays: registry, overlayCache: cache } })
    compose({ project: p, overlayResources: { o1: resource }, extra: { overlays: registry, overlayCache: cache } })
    expect(r.measures).toBe(1)
    shared.value = 1
    compose({ project: p, overlayResources: { o1: resource }, extra: { overlays: registry, overlayCache: cache } })
    expect(r.measures).toBe(2)
  })

  it('stays bounded across repeated resource replacement', () => {
    const cache = createOverlayMeasurementCache()
    const registry = createOverlayRegistry([synthetic()])
    for (let i = 0; i < 25; i += 1) {
      compose({
        project: project(),
        overlayResources: { o1: { i } },
        extra: { overlays: registry, overlayCache: cache },
      })
    }
    expect(cache.entries.size).toBe(1)
  })
})

describe('the package boundary holds', () => {
  const raw = readFileSync(join(__dirname, '..', 'src', 'composeFrame.ts'), 'utf8')
  const code = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')

  it('imports nothing from the project resolver', () => {
    // The invariant, made a source gate: a second interpreter cannot exist if
    // this file cannot reach the functions that interpret.
    const imports = code.match(/^import[\s\S]*?from '[^']+'/gm) ?? []
    const core = imports.filter((line) => line.includes('@pictor-sdk/video-core'))
    for (const line of core) {
      expect(line, 'video-core imports must be types only').toMatch(/^import type/)
    }
  })

  it('calls no timeline, playlist or resolver function', () => {
    for (const forbidden of [
      'activeAt',
      'clipAt',
      'layout(',
      'timelineToSource',
      'sourceToTimeline',
      'playlistOf',
      'clipIdForWindow',
      'resolveVideoScene',
      'projectDuration',
      'clipDuration',
    ]) {
      expect(code, forbidden).not.toContain(forbidden)
    }
  })

  it('never names a project', () => {
    expect(code).not.toMatch(/\bVideoProject\b/)
    expect(code).not.toMatch(/\.clips\b/)
    expect(code).not.toMatch(/\.overlays\.length/)
  })

  it('never inspects an overlay payload', () => {
    expect(code).not.toMatch(/\bVideoOverlay\b/)
    expect(code).not.toMatch(/\.data\b/)
  })

  it('has no preview-or-export mode', () => {
    expect(code).not.toMatch(/'preview'\s*\|\s*'export'/)
    expect(code).not.toMatch(/\bmode\b\s*[?:]/)
  })
})

describe('mutating the scene changes what is drawn', () => {
  /**
   * The gate on the gate.
   *
   * Tests that pass whatever the scene says are not testing that the scene is
   * obeyed. Each of these deliberately corrupts a resolved scene and requires
   * the interpreter's output to change with it.
   */
  const base = () => resolveVideoScene(projectOf([clip('a', 20_000_000)], [overlay('o1')]), 0)

  it('notices a reordered command list', () => {
    const scene = base()
    const straight = compose({ scene, renderers: [synthetic()], overlayResources: { o1: {} } })
    const swapped: VideoScene = {
      ...scene,
      commands: [scene.commands[1]!, scene.commands[0]!, scene.commands[2]!],
    }
    const mutated = compose({ scene: swapped, renderers: [synthetic()], overlayResources: { o1: {} } })
    expect(mutated.ops).not.toEqual(straight.ops)
    expect(straight.ops[0]).toBe('drawColor')
    expect(mutated.ops[0]).not.toBe('drawColor')
  })

  it('notices a changed transform', () => {
    const scene = base()
    const straight = compose({ scene })
    const moved: VideoScene = {
      ...scene,
      commands: scene.commands.map((c) =>
        c.op === 'video' ? { ...c, matrix: [1, 0, 0, 1, 0.3, 0.1] as const } : c,
      ),
    }
    const mutated = compose({ scene: moved })
    expect(mutated.ops).not.toEqual(straight.ops)
    expect(mutated.calls.some((c) => c.op === 'translate')).toBe(true)
    expect(straight.calls.some((c) => c.op === 'translate')).toBe(false)
  })

  it('notices a changed opacity', () => {
    const scene = base()
    const faded: VideoScene = {
      ...scene,
      commands: scene.commands.map((c) => (c.op === 'video' ? { ...c, opacity: 0 } : c)),
    }
    expect(compose({ scene: faded }).ops).not.toContain('drawImageRectOptions')
    expect(compose({ scene }).ops).toContain('drawImageRectOptions')
  })

  it('notices a changed window identity', () => {
    const scene = base()
    const wrong: VideoScene = {
      ...scene,
      commands: scene.commands.map((c) => (c.op === 'video' ? { ...c, windowIndex: 7 } : c)),
    }
    expect(compose({ scene: wrong, windowIndex: 0, clipId: 'a' }).outcome).toBe('mismatch')
  })

  it('notices a command it does not know', () => {
    const scene = base()
    const alien: VideoScene = {
      ...scene,
      commands: [...scene.commands, { op: 'from-the-future' } as never],
    }
    expect(compose({ scene: alien }).outcome).toBe('unknown-command')
  })
})
