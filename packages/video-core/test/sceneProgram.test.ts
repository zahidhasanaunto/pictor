import { describe, expect, it } from 'vitest'
import {
  VIDEO_SCENE_PROGRAM_VERSION,
  compileVideoSceneProgram,
  createVideoProject,
  projectDuration,
  resolveVideoScene,
  segmentIndexAt,
  validateSceneProgram,
} from '../src'
import type { SceneOverlay, SceneVideo, VideoClip, VideoOverlay, VideoProject } from '../src'

/**
 * The scene program: a project compiled to timestamped segments.
 *
 * The property that matters is **coverage**. A backend selects a segment by
 * binary search and executes it; if the program has a gap, an overlap, an empty
 * segment or a boundary in the wrong place, the backend cannot notice — it will
 * draw the wrong scene, or none, and encode that permanently.
 *
 * So these are mostly about the shape of the interval list rather than pixels,
 * and every boundary is probed at ±1 µs.
 */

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

const overlay = (id: string, start: number, duration: number): VideoOverlay => ({
  id,
  type: 'text',
  start,
  duration,
  transform: { x: 0.5, y: 0.5, scale: 1, rotation: 0 },
  opacity: 1,
  data: { note: 'opaque' },
})

const projectOf = (clips: VideoClip[], overlays: VideoOverlay[] = []): VideoProject => ({
  ...createVideoProject(),
  clips,
  overlays,
})

const edgesOf = (p: ReturnType<typeof compileVideoSceneProgram>) => {
  const out = new Set<number>()
  for (const s of p.segments) {
    out.add(s.fromUs)
    out.add(s.toUs)
  }
  return [...out].sort((a, b) => a - b)
}

const videoIdOf = (commands: readonly unknown[]): string | null => {
  const v = commands.find((c) => (c as SceneVideo).op === 'video') as SceneVideo | undefined
  return v ? v.clipId : null
}

const overlayIdsOf = (commands: readonly unknown[]): string[] =>
  commands
    .filter((c) => (c as SceneOverlay).op === 'overlay')
    .map((c) => (c as SceneOverlay).overlayId)

const GRIDS: Array<{ name: string; project: VideoProject }> = [
  { name: 'one clip', project: projectOf([clip('a', 10_000_000)]) },
  { name: 'two clips', project: projectOf([clip('a', 10_000_000), clip('b', 6_000_000)]) },
  {
    name: 'trimmed',
    project: projectOf([
      clip('a', 10_000_000, { sourceIn: 2_000_000, sourceOut: 6_500_000 }),
      clip('b', 10_000_000),
    ]),
  },
  {
    name: 'speeds',
    project: projectOf([clip('a', 10_000_000, { speed: 2 }), clip('b', 9_000_000, { speed: 0.5 })]),
  },
  {
    name: 'awkward speed and trim',
    project: projectOf([
      clip('a', 10_000_000, { speed: 1.37, sourceIn: 333, sourceOut: 7_777_777 }),
      clip('b', 4_000_000, { speed: 3 }),
    ]),
  },
  {
    name: 'photo between videos',
    project: projectOf([
      clip('a', 5_000_000),
      clip('p', 3_000_000, { kind: 'photo' }),
      clip('b', 5_000_000),
    ]),
  },
  {
    name: 'empty trim between videos',
    project: projectOf([
      clip('a', 5_000_000),
      clip('e', 5_000_000, { sourceIn: 7, sourceOut: 7 }),
      clip('b', 5_000_000),
    ]),
  },
  {
    name: 'overlays entering and leaving',
    project: projectOf(
      [clip('a', 20_000_000)],
      [
        overlay('early', 0, 5_000_000),
        overlay('mid', 3_000_000, 9_000_000),
        overlay('late', 15_000_000, 5_000_000),
      ],
    ),
  },
  {
    name: 'overlay boundary coinciding with a seam',
    project: projectOf(
      [clip('a', 10_000_000), clip('b', 10_000_000)],
      [overlay('o', 10_000_000, 5_000_000)],
    ),
  },
  {
    name: 'overlay spanning the whole project',
    project: projectOf([clip('a', 8_000_000), clip('b', 8_000_000)], [overlay('o', 0, 16_000_000)]),
  },
]

describe('a program covers the timeline exactly once', () => {
  for (const { name, project } of GRIDS) {
    it(`is sorted, contiguous and gap-free for ${name}`, () => {
      expect(validateSceneProgram(compileVideoSceneProgram(project)), name).toEqual([])
    })

    it(`starts at zero and ends at the duration for ${name}`, () => {
      const program = compileVideoSceneProgram(project)
      expect(program.segments[0]!.fromUs).toBe(0)
      expect(program.segments[program.segments.length - 1]!.toUs).toBe(projectDuration(project))
    })

    it(`has no empty segment for ${name}`, () => {
      for (const s of compileVideoSceneProgram(project).segments) {
        expect(s.toUs, `${name} ${s.fromUs}..${s.toUs}`).toBeGreaterThan(s.fromUs)
      }
    })
  }

  it('is empty for a project with no duration', () => {
    const program = compileVideoSceneProgram(projectOf([]))
    expect(program.segments).toEqual([])
    expect(validateSceneProgram(program)).toEqual([])
  })
})

describe('the segment agrees with the resolver at every instant', () => {
  for (const { name, project } of GRIDS) {
    it(`matches at and either side of every boundary for ${name}`, () => {
      const program = compileVideoSceneProgram(project)
      const duration = projectDuration(project)
      const probes = new Set<number>()
      for (const edge of edgesOf(program)) {
        probes.add(edge - 1)
        probes.add(edge)
        probes.add(edge + 1)
      }
      for (const s of program.segments) {
        probes.add(s.fromUs + Math.floor((s.toUs - s.fromUs) / 2))
      }
      for (const t of probes) {
        if (t < 0 || t >= duration) continue
        const index = segmentIndexAt(program, t)
        expect(index, `${name} has no segment at ${t}`).toBeGreaterThanOrEqual(0)
        const segment = program.segments[index]!
        const direct = resolveVideoScene(project, t)
        expect(videoIdOf(segment.commands), `${name} clip at ${t}`).toBe(videoIdOf(direct.commands))
        expect(overlayIdsOf(segment.commands), `${name} overlays at ${t}`).toEqual(
          overlayIdsOf(direct.commands),
        )
      }
    })
  }
})

describe('boundaries come from placements and overlay spans, and nowhere else', () => {
  it('cuts at a seam', () => {
    const p = compileVideoSceneProgram(projectOf([clip('a', 10_000_000), clip('b', 5_000_000)]))
    expect(edgesOf(p)).toContain(10_000_000)
  })

  it('cuts where a trim moved the seam', () => {
    const p = compileVideoSceneProgram(
      projectOf([
        clip('a', 10_000_000, { sourceIn: 2_000_000, sourceOut: 6_000_000 }),
        clip('b', 5_000_000),
      ]),
    )
    expect(edgesOf(p)).toContain(4_000_000)
  })

  it('cuts where speed moved the seam', () => {
    const p = compileVideoSceneProgram(
      projectOf([clip('a', 10_000_000, { speed: 2 }), clip('b', 5_000_000)]),
    )
    expect(edgesOf(p)).toContain(5_000_000)
  })

  it('cuts at an overlay entering and leaving', () => {
    const p = compileVideoSceneProgram(
      projectOf([clip('a', 20_000_000)], [overlay('o', 4_000_000, 3_000_000)]),
    )
    expect(edgesOf(p)).toContain(4_000_000)
    expect(edgesOf(p)).toContain(7_000_000)
  })

  it('collapses a boundary two things share', () => {
    const p = compileVideoSceneProgram(
      projectOf([clip('a', 10_000_000), clip('b', 10_000_000)], [overlay('o', 10_000_000, 5_000_000)]),
    )
    expect(validateSceneProgram(p)).toEqual([])
    expect(edgesOf(p).filter((e) => e === 10_000_000)).toHaveLength(1)
  })

  it('clamps an overlay running past the end', () => {
    const p = compileVideoSceneProgram(
      projectOf([clip('a', 5_000_000)], [overlay('o', 1_000_000, 999_000_000)]),
    )
    expect(validateSceneProgram(p)).toEqual([])
    expect(p.segments[p.segments.length - 1]!.toUs).toBe(5_000_000)
  })

  it('does not depend on frame rate', () => {
    const p = compileVideoSceneProgram(
      projectOf([clip('a', 10_000_000), clip('b', 5_000_000)], [overlay('o', 2_000_000, 3_000_000)]),
    )
    expect(p.segments).toHaveLength(4)
  })
})

describe('adjacent segments merge only when they mean the same thing', () => {
  it('merges a clip split by nothing', () => {
    const p = compileVideoSceneProgram(
      projectOf([clip('a', 10_000_000)], [overlay('o', 0, 10_000_000)]),
    )
    expect(p.segments).toHaveLength(1)
  })

  it('does not merge across a seam between identical-looking clips', () => {
    const p = compileVideoSceneProgram(projectOf([clip('a', 5_000_000), clip('b', 5_000_000)]))
    expect(p.segments).toHaveLength(2)
    expect(videoIdOf(p.segments[0]!.commands)).toBe('a')
    expect(videoIdOf(p.segments[1]!.commands)).toBe('b')
  })

  it('does not merge across an overlay boundary', () => {
    const p = compileVideoSceneProgram(
      projectOf([clip('a', 10_000_000)], [overlay('o', 4_000_000, 3_000_000)]),
    )
    expect(p.segments).toHaveLength(3)
    expect(overlayIdsOf(p.segments[0]!.commands)).toEqual([])
    expect(overlayIdsOf(p.segments[1]!.commands)).toEqual(['o'])
    expect(overlayIdsOf(p.segments[2]!.commands)).toEqual([])
  })

  it('leaves a photo span with no video command', () => {
    const p = compileVideoSceneProgram(
      projectOf([clip('a', 5_000_000), clip('p', 3_000_000, { kind: 'photo' }), clip('b', 5_000_000)]),
    )
    expect(validateSceneProgram(p)).toEqual([])
    const during = p.segments[segmentIndexAt(p, 6_000_000)]!
    expect(videoIdOf(during.commands)).toBeNull()
  })
})

describe('the program is portable and selection is a lookup', () => {
  const project = projectOf(
    [clip('a', 10_000_000), clip('b', 6_000_000)],
    [overlay('o', 3_000_000, 9_000_000)],
  )

  it('survives a JSON round trip unchanged', () => {
    const p = compileVideoSceneProgram(project)
    expect(JSON.parse(JSON.stringify(p))).toEqual(p)
  })

  it('stamps its schema version', () => {
    expect(compileVideoSceneProgram(project).version).toBe(VIDEO_SCENE_PROGRAM_VERSION)
  })

  it('is deterministic', () => {
    expect(compileVideoSceneProgram(project)).toEqual(compileVideoSceneProgram(project))
  })

  it('finds nothing outside its range', () => {
    const p = compileVideoSceneProgram(project)
    expect(segmentIndexAt(p, -1)).toBe(-1)
    expect(segmentIndexAt(p, p.durationUs)).toBe(-1)
    expect(segmentIndexAt(p, p.durationUs + 1_000_000)).toBe(-1)
  })

  it('gives a boundary instant to the segment that starts there', () => {
    const p = compileVideoSceneProgram(project)
    for (let i = 0; i < p.segments.length; i += 1) {
      const s = p.segments[i]!
      expect(segmentIndexAt(p, s.fromUs)).toBe(i)
      if (s.toUs < p.durationUs) expect(segmentIndexAt(p, s.toUs)).toBe(i + 1)
    }
  })

  it('has far fewer segments than an export has frames', () => {
    expect(compileVideoSceneProgram(project).segments.length).toBeLessThan(10)
  })
})
