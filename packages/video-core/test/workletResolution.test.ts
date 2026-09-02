import { describe, expect, it } from 'vitest'
import { clipAt, layout, timelineToSource, clipIdForWindow, playlistOf } from '../src'
import type { VideoClip, VideoProject } from '../src'
import { createVideoProject } from '../src'

/**
 * The inlined resolution, held to the composed one.
 *
 * `clipAt` runs on the UI runtime as part of the video composition, so it may
 * not call `layout` or `timelineToSource` — a worklet does not link them. It
 * therefore states the placement walk and the source mapping a second time, and
 * a second statement of a rule drifts unless something holds the two together.
 *
 * This is that something. It is not a spot check: it walks both sides of every
 * seam, the final instant, and past the end, over a grid of trims and speeds.
 */

const clip = (
  id: string,
  over: Partial<Pick<VideoClip, 'speed' | 'sourceIn' | 'sourceOut' | 'kind'>> = {},
): VideoClip => ({
  id,
  kind: 'video',
  source: `file:///${id}.mp4`,
  metadata: { duration: 10_000_000 },
  sourceIn: 0,
  sourceOut: 10_000_000,
  speed: 1,
  transform: { x: 0.5, y: 0.5, scale: 1, rotation: 0 },
  opacity: 1,
  ...over,
})

const projectOf = (...clips: VideoClip[]): VideoProject => ({
  ...createVideoProject(),
  clips,
})

/** `clipAt` expressed through the composed helpers — the reference. */
function composedClipAt(project: VideoProject, time: number) {
  const placements = layout(project)
  if (placements.length === 0) return null
  const total = placements[placements.length - 1]!.end
  const t = Number.isFinite(time) ? Math.max(0, Math.min(total, Math.round(time))) : 0
  for (const placement of placements) {
    const isLast = placement === placements[placements.length - 1]
    const atFinalInstant = isLast && t === placement.end
    if (!(t >= placement.start && (t < placement.end || atFinalInstant))) continue
    const sourceTime = atFinalInstant
      ? Math.max(placement.clip.sourceIn, placement.clip.sourceOut - 1)
      : timelineToSource(placement, t)
    return { placement, sourceTime }
  }
  return null
}

const GRIDS: Array<{ name: string; project: VideoProject }> = [
  { name: 'two plain clips', project: projectOf(clip('a'), clip('b')) },
  {
    name: 'trimmed then plain',
    project: projectOf(clip('a', { sourceIn: 2_000_000, sourceOut: 6_500_000 }), clip('b')),
  },
  {
    name: 'speeds either side',
    project: projectOf(clip('a', { speed: 2 }), clip('b', { speed: 0.5 })),
  },
  {
    name: 'awkward speed and trim',
    project: projectOf(
      clip('a', { speed: 1.37, sourceIn: 333, sourceOut: 7_777_777 }),
      clip('b', { speed: 3 }),
      clip('c', { sourceIn: 1, sourceOut: 2_000_001 }),
    ),
  },
  { name: 'single clip', project: projectOf(clip('a')) },
  { name: 'empty', project: projectOf() },
]

describe('the inlined walk equals the composed one', () => {
  for (const { name, project } of GRIDS) {
    it(`agrees everywhere on ${name}`, () => {
      const placements = layout(project)
      const total = placements.length === 0 ? 0 : placements[placements.length - 1]!.end
      const times = new Set<number>([0, -1, -1_000_000, total, total + 1, total + 5_000_000])
      // Every seam, and one microsecond either side of it.
      for (const p of placements) {
        for (const edge of [p.start, p.end]) {
          times.add(edge - 1)
          times.add(edge)
          times.add(edge + 1)
        }
        // And a scatter through the interior.
        for (let k = 1; k < 8; k += 1) {
          times.add(p.start + Math.floor(((p.end - p.start) * k) / 8))
        }
      }
      for (const t of times) {
        const mine = clipAt(project, t)
        const reference = composedClipAt(project, t)
        expect(mine?.placement.clip.id ?? null, `clip at ${t}`).toBe(
          reference?.placement.clip.id ?? null,
        )
        expect(mine?.sourceTime ?? null, `sourceTime at ${t}`).toBe(
          reference?.sourceTime ?? null,
        )
        expect(mine?.placement.start ?? null, `start at ${t}`).toBe(
          reference?.placement.start ?? null,
        )
        expect(mine?.placement.end ?? null, `end at ${t}`).toBe(reference?.placement.end ?? null)
        expect(mine?.placement.index ?? null, `index at ${t}`).toBe(
          reference?.placement.index ?? null,
        )
      }
    })
  }
})

describe('window indices resolve to the same clips the playlist has', () => {
  const withPhoto = projectOf(
    clip('a'),
    clip('p', { kind: 'photo' }),
    clip('empty', { sourceIn: 5, sourceOut: 5 }),
    clip('b'),
  )

  for (const { name, project } of [...GRIDS, { name: 'with gaps', project: withPhoto }]) {
    it(`matches playlistOf on ${name}`, () => {
      const { items } = playlistOf(project)
      for (let i = 0; i < items.length; i += 1) {
        expect(clipIdForWindow(project, i), `window ${i}`).toBe(items[i]!.clipId)
      }
      // And nothing beyond the end resolves.
      expect(clipIdForWindow(project, items.length)).toBeNull()
      expect(clipIdForWindow(project, -1)).toBeNull()
      expect(clipIdForWindow(project, 1.5)).toBeNull()
    })
  }

  it('skips a photo and an empty window, so indices are not clip indices', () => {
    // The case that makes this worth a test: `project.clips[1]` is the photo,
    // but window 1 is clip `b`.
    expect(clipIdForWindow(withPhoto, 0)).toBe('a')
    expect(clipIdForWindow(withPhoto, 1)).toBe('b')
    expect(clipIdForWindow(withPhoto, 2)).toBeNull()
  })
})
