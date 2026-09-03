import { describe, expect, it } from 'vitest'
import {
  createVideoProject,
  playlistOf,
  resolveVideoScene,
  sceneMatrixFor,
  VIDEO_SCENE_VERSION,
} from '../src'
import type { SceneOverlay, SceneVideo, VideoClip, VideoOverlay, VideoProject } from '../src'

/**
 * The scene resolver, which is the **only** interpreter of a project.
 *
 * Two backends raster the result — one Skia, one raw GL — and the whole point of
 * the arrangement is that neither of them decides anything about the project.
 * So these tests are about what the resolver settles: which clip, which window,
 * where, how opaque, in what order. A backend disagreeing with any of it would
 * be a second interpreter, which the revised invariant forbids.
 */

const clip = (
  id: string,
  durationUs: number,
  over: Partial<VideoClip> = {},
): VideoClip => ({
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

const overlay = (id: string, start: number, duration: number, over: Partial<VideoOverlay> = {}): VideoOverlay => ({
  id,
  type: 'text',
  start,
  duration,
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

const videoOf = (project: VideoProject, timeUs: number): SceneVideo | undefined =>
  resolveVideoScene(project, timeUs).commands.find((c) => c.op === 'video') as SceneVideo | undefined

const overlaysOf = (project: VideoProject, timeUs: number): SceneOverlay[] =>
  resolveVideoScene(project, timeUs).commands.filter((c) => c.op === 'overlay') as SceneOverlay[]

describe('a scene is pure and symbolic', () => {
  const project = projectOf([clip('a', 10_000_000)], [overlay('o', 0, 10_000_000)])

  it('gives deep-equal scenes for equal inputs', () => {
    expect(resolveVideoScene(project, 1_234_567)).toEqual(resolveVideoScene(project, 1_234_567))
  })

  it('carries no negative zero, which JSON does not preserve', () => {
    // `sin(0)` produces one and it lands in the matrix. Across the boundary one
    // side would hold -0 and the other 0, unequal for a difference no pixel can
    // show.
    const scene = resolveVideoScene(project, 2_000_000)
    for (const command of scene.commands) {
      if (command.op === 'clear') continue
      for (const n of command.matrix) expect(Object.is(n, -0)).toBe(false)
    }
  })

  it('survives a JSON round trip unchanged', () => {
    // The portability property, stated as a test: a scene resolved on one
    // runtime has to be executable on Media3's GL thread, which shares no
    // handle with it. Anything native in here would not survive this.
    const scene = resolveVideoScene(project, 2_000_000)
    expect(JSON.parse(JSON.stringify(scene))).toEqual(scene)
  })

  it('holds no native resource, only names', () => {
    const scene = resolveVideoScene(project, 2_000_000)
    for (const command of scene.commands) {
      for (const value of Object.values(command)) {
        const kind = typeof value
        expect(['string', 'number', 'boolean', 'object'], command.op).toContain(kind)
        if (kind === 'object') expect(Array.isArray(value), command.op).toBe(true)
      }
    }
  })

  it('stamps the schema version it was produced by', () => {
    // The scene crosses a boundary; a native interpreter compiled against one
    // shape must be able to refuse another rather than guess.
    expect(resolveVideoScene(project, 0).version).toBe(VIDEO_SCENE_VERSION)
  })

  it('always clears first', () => {
    for (const t of [0, 5_000_000, 9_999_999, 50_000_000]) {
      expect(resolveVideoScene(project, t).commands[0]!.op, `at ${t}`).toBe('clear')
    }
  })

  it('clears even when there is nothing else to draw', () => {
    const empty = resolveVideoScene(projectOf([]), 0)
    expect(empty.commands.map((c) => c.op)).toEqual(['clear'])
  })

  it('carries the project size, so placement needs nothing else', () => {
    expect(resolveVideoScene(project, 0).projectSize).toEqual(project.size)
  })
})

describe('seam selection comes only from the resolver', () => {
  const two = projectOf([clip('a', 10_000_000), clip('b', 10_000_000)])

  it('hands over at the exact microsecond', () => {
    expect(videoOf(two, 9_999_999)!.clipId).toBe('a')
    expect(videoOf(two, 10_000_000)!.clipId).toBe('b')
    expect(videoOf(two, 10_000_001)!.clipId).toBe('b')
  })

  it('moves the window index with the clip', () => {
    expect(videoOf(two, 9_999_999)!.windowIndex).toBe(0)
    expect(videoOf(two, 10_000_000)!.windowIndex).toBe(1)
  })

  it('follows a trim', () => {
    const trimmed = projectOf([
      clip('a', 10_000_000, { sourceIn: 2_000_000, sourceOut: 6_000_000 }),
      clip('b', 10_000_000),
    ])
    expect(videoOf(trimmed, 3_999_999)!.clipId).toBe('a')
    expect(videoOf(trimmed, 4_000_000)!.clipId).toBe('b')
  })

  it('follows speed', () => {
    const fast = projectOf([clip('a', 10_000_000, { speed: 2 }), clip('b', 10_000_000)])
    expect(videoOf(fast, 4_999_999)!.clipId).toBe('a')
    expect(videoOf(fast, 5_000_000)!.clipId).toBe('b')
  })

  it('reports the source time, so a backend never derives one', () => {
    const fast = projectOf([clip('a', 10_000_000, { speed: 2 })])
    expect(videoOf(fast, 1_000_000)!.sourceTimeUs).toBe(2_000_000)
  })
})

describe('window identity skips what does not play', () => {
  const withGaps = projectOf([
    clip('photo', 3_000_000, { kind: 'photo' }),
    clip('a', 10_000_000),
    clip('empty', 5_000_000, { sourceIn: 5, sourceOut: 5 }),
    clip('b', 10_000_000),
  ])

  it('agrees with the playlist at every window', () => {
    const { items } = playlistOf(withGaps)
    const seen = new Map<string, number>()
    for (let t = 0; t < 25_000_000; t += 250_000) {
      const v = videoOf(withGaps, t)
      if (v) seen.set(v.clipId, v.windowIndex)
    }
    for (let i = 0; i < items.length; i += 1) {
      expect(seen.get(items[i]!.clipId), `window ${i}`).toBe(i)
    }
  })

  it('never emits a video command for a clip that cannot play', () => {
    // A photo occupies timeline span but produces no window. Emitting a command
    // naming a window it does not have is how a backend draws the wrong clip.
    const atPhoto = videoOf(withGaps, 1_000_000)
    expect(atPhoto).toBeUndefined()
  })

  it('does not let an unplayable clip shift the indices after it', () => {
    expect(videoOf(withGaps, 5_000_000)!.windowIndex).toBe(0)
    expect(videoOf(withGaps, 20_000_000)!.windowIndex).toBe(1)
  })
})

describe('overlay ordering comes only from the resolver', () => {
  const three = projectOf(
    [clip('a', 20_000_000)],
    [
      overlay('first', 0, 20_000_000),
      overlay('second', 0, 20_000_000),
      overlay('third', 0, 20_000_000),
    ],
  )

  it('numbers them contiguously from zero, in project order', () => {
    const drawn = overlaysOf(three, 1_000_000)
    expect(drawn.map((o) => o.overlayId)).toEqual(['first', 'second', 'third'])
    expect(drawn.map((o) => o.z)).toEqual([0, 1, 2])
  })

  it('puts the video before every overlay', () => {
    const ops = resolveVideoScene(three, 1_000_000).commands.map((c) => c.op)
    expect(ops.indexOf('video')).toBeLessThan(ops.indexOf('overlay'))
  })

  it('renumbers when one leaves, leaving no gap', () => {
    const staggered = projectOf(
      [clip('a', 20_000_000)],
      [overlay('early', 0, 5_000_000), overlay('late', 0, 20_000_000)],
    )
    expect(overlaysOf(staggered, 1_000_000).map((o) => o.z)).toEqual([0, 1])
    const after = overlaysOf(staggered, 6_000_000)
    expect(after.map((o) => o.overlayId)).toEqual(['late'])
    expect(after.map((o) => o.z)).toEqual([0])
  })

  it('drops an overlay a backend has not prepared', () => {
    // Better an absent command than a backend discovering mid-frame that it
    // cannot draw something.
    const drawn = resolveVideoScene(three, 1_000_000, { preparedOverlayIds: ['second'] })
      .commands.filter((c) => c.op === 'overlay') as SceneOverlay[]
    expect(drawn.map((o) => o.overlayId)).toEqual(['second'])
    expect(drawn[0]!.z).toBe(0)
  })

  it('carries the type without interpreting it', () => {
    const custom = projectOf(
      [clip('a', 20_000_000)],
      [overlay('poll', 0, 20_000_000, { type: 'host-poll-sticker' })],
    )
    expect(overlaysOf(custom, 0)[0]!.kind).toBe('host-poll-sticker')
  })

  it('names a resource rather than describing one', () => {
    expect(overlaysOf(three, 0)[0]!.resourceId).toBe('first')
  })
})

describe('placement and opacity are settled here', () => {
  it('gives the identity matrix for an untransformed clip', () => {
    const v = videoOf(projectOf([clip('a', 10_000_000)]), 0)!
    expect(v.matrix[0]).toBeCloseTo(1, 12)
    expect(v.matrix[1]).toBeCloseTo(0, 12)
    expect(v.matrix[2]).toBeCloseTo(0, 12)
    expect(v.matrix[3]).toBeCloseTo(1, 12)
    expect(v.matrix[4]).toBeCloseTo(0, 12)
    expect(v.matrix[5]).toBeCloseTo(0, 12)
  })

  it('moves the origin with the centre', () => {
    const moved = projectOf([
      clip('a', 10_000_000, { transform: { x: 0.25, y: 0.75, scale: 1, rotation: 0 } }),
    ])
    const v = videoOf(moved, 0)!
    // Project units, not normalised: the resolver converts once. A 1080x1920
    // project centred at (0.25, 0.75) puts the box origin at 270-540 and
    // 1440-960.
    expect(v.matrix[4]).toBeCloseTo(-270, 9)
    expect(v.matrix[5]).toBeCloseTo(480, 9)
  })

  it('encodes flips as negative scale', () => {
    const flipped = sceneMatrixFor(
      { x: 0.5, y: 0.5, scale: 2, rotation: 0, flipX: true },
      1080,
      1920,
      540,
      960,
    )
    expect(flipped[0]).toBeCloseTo(-2, 12)
    expect(flipped[3]).toBeCloseTo(2, 12)
  })

  it('rotates before placing, not after', () => {
    const turned = sceneMatrixFor(
      { x: 0.5, y: 0.5, scale: 1, rotation: Math.PI / 2 },
      1080,
      1920,
      540,
      960,
    )
    expect(turned[0]).toBeCloseTo(0, 12)
    expect(turned[1]).toBeCloseTo(1, 12)
    expect(turned[2]).toBeCloseTo(-1, 12)
    expect(turned[3]).toBeCloseTo(0, 12)
  })

  it('clamps opacity rather than trusting it', () => {
    for (const [stored, expected] of [[-1, 0], [2, 1], [Number.NaN, 1], [0.4, 0.4]] as const) {
      const p = projectOf([clip('a', 10_000_000, { opacity: stored })])
      expect(videoOf(p, 0)!.opacity).toBe(expected)
    }
  })

  it('clamps overlay opacity too', () => {
    const p = projectOf([clip('a', 10_000_000)], [overlay('o', 0, 10_000_000, { opacity: 5 })])
    expect(overlaysOf(p, 0)[0]!.opacity).toBe(1)
  })
})
