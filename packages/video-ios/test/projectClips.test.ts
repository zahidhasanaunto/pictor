import { describe, expect, it } from 'vitest'
import { createVideoClip, createVideoProject } from '@pictor-sdk/video-core'
import { backgroundHexOf, clipsFromProject } from '../src/projectClips'

const clip = (init: Parameters<typeof createVideoClip>[3] & { src: string }) =>
  createVideoClip('video', init.src, { duration: 2_000_000, fps: 30 }, init)

const resolve = (source: unknown) => (typeof source === 'string' ? source : null)

describe('clipsFromProject', () => {
  it('carries the trim window, the rate and the mute through unchanged', () => {
    const project = createVideoProject({
      clips: [
        clip({ src: '/a.mp4', id: 'a', sourceIn: 500_000, sourceOut: 2_000_000, speed: 1 }),
        clip({ src: '/b.mp4', id: 'b', sourceIn: 0, sourceOut: 2_000_000, speed: 2, muted: true }),
      ],
    })
    expect(clipsFromProject(project, resolve)).toEqual({
      problems: [],
      clips: [
        { uri: '/a.mp4', sourceInUs: 500_000, sourceOutUs: 2_000_000, speed: 1, muted: false },
        { uri: '/b.mp4', sourceInUs: 0, sourceOutUs: 2_000_000, speed: 2, muted: true },
      ],
    })
  })

  it('names a clip the host cannot resolve rather than exporting a shorter film', () => {
    const project = createVideoProject({
      clips: [clip({ src: '/a.mp4', id: 'a' }), createVideoClip('video', 42, { duration: 1 })],
    })
    const result = clipsFromProject(project, resolve)
    expect(result.clips).toHaveLength(1)
    expect(result.problems).toHaveLength(1)
    expect(result.problems[0]).toMatch(/could not resolve its source/)
  })

  it('reports a photo as a problem, because its span still owns timeline', () => {
    const project = createVideoProject({
      clips: [clip({ src: '/a.mp4', id: 'a' }), createVideoClip('photo', '/p.jpg')],
    })
    const result = clipsFromProject(project, resolve)
    expect(result.clips).toHaveLength(1)
    expect(result.problems.join(' ')).toMatch(/photo/i)
  })

  it('reports an empty trim window rather than inserting nothing', () => {
    const project = createVideoProject({
      clips: [clip({ src: '/a.mp4', id: 'a', sourceIn: 1_000_000, sourceOut: 1_000_000 })],
    })
    expect(clipsFromProject(project, resolve).clips).toHaveLength(0)
    expect(clipsFromProject(project, resolve).problems).toHaveLength(1)
  })
})

describe('backgroundHexOf', () => {
  it('takes the project colour', () => {
    const project = createVideoProject({ background: { kind: 'color', color: '#808080' } })
    expect(backgroundHexOf(project)).toBe('#808080')
  })

  it('resolves transparent to black, because an H.264 frame has no alpha', () => {
    const project = createVideoProject({ background: { kind: 'transparent' } })
    expect(backgroundHexOf(project)).toBe('#000000')
  })

  it('refuses a colour the native parser would mis-scan', () => {
    const project = createVideoProject({ background: { kind: 'color', color: 'rebeccapurple' } })
    expect(backgroundHexOf(project)).toBe('#000000')
  })
})
