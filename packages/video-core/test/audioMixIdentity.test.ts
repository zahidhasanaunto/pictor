import { describe, expect, it } from 'vitest'
import {
  compileAudioMixProgram,
  createAudioItem,
  createVideoClip,
  createVideoProject,
  type Micros,
  type VideoProject,
} from '../src'

/**
 * What may and may not change the sound.
 *
 * A preview mix is cached by the compiled program. That makes this file the
 * real specification of the cache: anything the program is blind to cannot
 * invalidate a mix, and anything it reflects must. Getting the first wrong
 * rebuilds seconds of audio because somebody tapped a clip; getting the second
 * wrong plays the previous edit's sound and calls it the current one.
 *
 * The program is compared as JSON because that is exactly how the key is
 * derived — a field that changed but did not reach the serialisation would pass
 * a structural comparison and still be a stale mix.
 */

const S = 1_000_000

const project = (): VideoProject => ({
  ...createVideoProject(),
  clips: [
    createVideoClip(
      'video',
      { kind: 'uri', uri: 'clipa' },
      { duration: (10 * S) as Micros, size: { width: 100, height: 100 }, hasAudio: true },
      { id: 'c1' },
    ),
    createVideoClip(
      'video',
      { kind: 'uri', uri: 'clipb' },
      { duration: (6 * S) as Micros, size: { width: 100, height: 100 }, hasAudio: true },
      { id: 'c2', speed: 2 },
    ),
  ],
  audio: [
    createAudioItem(
      'music',
      { kind: 'uri', uri: 'song' },
      { duration: (30 * S) as Micros, hasAudio: true },
      {
        id: 'a1',
        start: 0 as Micros,
        sourceIn: 0 as Micros,
        sourceOut: (8 * S) as Micros,
        gain: 0.6,
        fadeIn: (1 * S) as Micros,
        fadeOut: (2 * S) as Micros,
      },
    ),
  ],
})

const key = (p: VideoProject) => JSON.stringify(compileAudioMixProgram(p))
const base = key(project())

/** Edit the one audio item. */
const withAudio = (patch: Record<string, unknown>): VideoProject => {
  const p = project()
  return { ...p, audio: [{ ...p.audio[0]!, ...patch }] }
}

/** Edit the second clip. */
const withClip = (patch: Record<string, unknown>): VideoProject => {
  const p = project()
  return { ...p, clips: [p.clips[0]!, { ...p.clips[1]!, ...patch }] }
}

describe('what must not invalidate a prepared mix', () => {
  it('ignores the duration policy when no sound outlasts the picture', () => {
    // Not an oversight: with everything inside the sequence, both policies give
    // the same duration, so the sound really is identical.
    expect(key({ ...project(), durationPolicy: 'extend' })).toBe(base)
  })

  it('ignores anything the project does not carry', () => {
    /*
      Selection, the open sheet, the scroll position, which tool is showing:
      none of it is in the document, so none of it can reach the program. Stated
      as a test because the cost of getting it wrong is a rebuild every time
      someone taps a clip, and nothing on screen would explain the pause.
    */
    expect(key(project())).toBe(base)
  })

  it('ignores an overlay, which is picture and not sound', () => {
    const p = project()
    const withText = {
      ...p,
      overlays: [
        {
          id: 'text_1',
          type: 'text',
          start: 0 as Micros,
          duration: (2 * S) as Micros,
          opacity: 1,
          data: { text: 'hello' },
        },
      ],
    } as unknown as VideoProject
    expect(key(withText)).toBe(base)
  })

  it('ignores the project id and its metadata', () => {
    const p = project()
    expect(key({ ...p, id: 'something-else', meta: { title: 'x' } })).toBe(base)
  })
})

describe('what must invalidate a prepared mix', () => {
  const changes: [string, VideoProject][] = [
    ['a clip trim', withClip({ sourceOut: (3 * S) as Micros })],
    ['a clip speed', withClip({ speed: 3 })],
    ['a clip mute', withClip({ muted: true })],
    ['a clip losing its audio track', withClip({ metadata: { duration: (6 * S) as Micros, hasAudio: false } })],
    ['music position', withAudio({ start: (2 * S) as Micros })],
    ['music trim', withAudio({ sourceOut: (5 * S) as Micros })],
    ['music volume', withAudio({ gain: 0.5 })],
    ['a fade in', withAudio({ fadeIn: (2 * S) as Micros })],
    ['a fade out', withAudio({ fadeOut: (3 * S) as Micros })],
    ['a different source', withAudio({ source: { kind: 'uri', uri: 'other' } })],
    /*
      The policy only bites when a sound outlasts the picture, so the case has
      to build that. With the music ending inside the sequence both policies
      give the same duration and the same program — which is correct, and an
      assertion that it differs was simply wrong.
    */
    [
      'the duration policy, for a sound that outlasts the clips',
      {
        ...withAudio({ sourceOut: (20 * S) as Micros }),
        durationPolicy: 'extend' as const,
      },
    ],
  ]

  for (const [what, edited] of changes) {
    it(`changes the program for ${what}`, () => {
      expect(key(edited)).not.toBe(base)
    })
  }

  it('changes the program when a sound is added or removed', () => {
    const p = project()
    expect(key({ ...p, audio: [] })).not.toBe(base)
    expect(key({ ...p, audio: [...p.audio, { ...p.audio[0]!, id: 'a2' }] })).not.toBe(base)
  })

  it('changes the program when clips are reordered', () => {
    // Reordering moves every seam, and the music is re-timed against clips it
    // no longer sits over.
    const p = project()
    expect(key({ ...p, clips: [p.clips[1]!, p.clips[0]!] })).not.toBe(base)
  })
})
