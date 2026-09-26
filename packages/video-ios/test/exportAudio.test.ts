import { describe, expect, it } from 'vitest'
import {
  compileAudioMixProgram,
  createAudioItem,
  createVideoClip,
  createVideoProject,
} from '@pictor-sdk/video-core'
import { laneCountOf, musicSpansFor } from '../src/exportAudio'

const resolve = (source: unknown) => (typeof source === 'string' ? source : null)

/** The four-clip fixture the device runs use, so the two agree by construction. */
const fixture = () =>
  createVideoProject({
    size: { width: 270, height: 480 },
    clips: [
      createVideoClip('video', '/a.mp4', { duration: 2_000_000 },
        { id: 'a', sourceIn: 500_000, sourceOut: 2_000_000, speed: 1 }),
      createVideoClip('video', '/b.mp4', { duration: 2_000_000 },
        { id: 'b', sourceIn: 0, sourceOut: 2_000_000, speed: 2 }),
      createVideoClip('video', '/c.mp4', { duration: 2_000_000 },
        { id: 'c', sourceIn: 500_000, sourceOut: 1_500_000, speed: 0.5 }),
      createVideoClip('video', '/d.mp4', { duration: 1_000_000 },
        { id: 'd', sourceIn: 0, sourceOut: 1_000_000, speed: 1 }),
    ],
  })

describe('musicSpansFor', () => {
  it('returns nothing for a project with no added sound', () => {
    // A clip's own audio is inserted beside its video, not through here.
    expect(musicSpansFor(fixture(), resolve)).toEqual([])
  })

  it('places music where the compiled program puts it, with its gain', () => {
    const project = fixture()
    project.audio = [
      createAudioItem('music', '/song.m4a', { duration: 30_000_000 },
        { id: 'song', start: 0, sourceIn: 0, sourceOut: 5_500_000, gain: 0.4 }),
    ]
    const spans = musicSpansFor(project, resolve)
    // The closing sample sits one microsecond inside the half-open span, so the
    // de-click lands very near zero rather than exactly on it.
    spans[0]!.envelope[2]!.toGain = Number(spans[0]!.envelope[2]!.toGain.toFixed(5))
    expect(spans).toEqual([
      {
        lane: 0,
        uri: '/song.m4a',
        startUs: 0,
        endUs: 5_500_000,
        sourceInUs: 0,
        sourceOutUs: 5_500_000,
        /*
          Absolute volumes, already carrying the project's 0.4, and including
          the 5 ms de-click ramps the compiler puts at both edges.

          The de-clicks are not noise to be filtered out: cutting a waveform
          mid-cycle is an audible click, and the compiler is where that
          judgement is made. An adapter that dropped them because the project
          asked for no fade would be overruling the shared program on how sound
          is rendered.
        */
        envelope: [
          { fromUs: 0, toUs: 5_000, fromGain: 0, toGain: 0.4 },
          { fromUs: 5_000, toUs: 5_495_000, fromGain: 0.4, toGain: 0.4 },
          { fromUs: 5_495_000, toUs: 5_500_000, fromGain: 0.4, toGain: 0.00008 },
        ],
      },
    ])
  })

  it('carries a fade as the program shaped it, rather than reshaping it here', () => {
    const project = fixture()
    project.audio = [
      createAudioItem('music', '/song.m4a', { duration: 30_000_000 },
        { id: 'song', start: 0, sourceIn: 0, sourceOut: 2_000_000, gain: 1, fadeIn: 500_000 }),
    ]
    const span = musicSpansFor(project, resolve)[0]!
    /*
      The half-second fade, as a curve rather than a line.

      It overlaps the 5 ms de-click, and overlapping ramps multiply, so the
      first five milliseconds rise as a product of two ramps and the rest is
      linear. That is why the envelope is sampled from `gainAt` instead of being
      rebuilt from the ramps: no rearrangement of two linear ramps reproduces
      their product.
    */
    expect(span.envelope[0]).toMatchObject({ fromUs: 0, fromGain: 0 })
    const atHalf = span.envelope.find((step) => step.toUs === 500_000)
    expect(atHalf?.toGain).toBeCloseTo(1, 5)
    // Rising the whole way there, and never above the project's own gain.
    const rising = span.envelope.filter((step) => step.toUs <= 500_000)
    expect(rising.length).toBeGreaterThan(1)
    for (const step of rising) expect(step.toGain).toBeGreaterThanOrEqual(step.fromGain)
    for (const step of span.envelope) expect(step.toGain).toBeLessThanOrEqual(1)
  })

  it('gives overlapping sounds separate lanes, and reuses one that has finished', () => {
    const project = fixture()
    project.audio = [
      createAudioItem('music', '/a.m4a', { duration: 9_000_000 },
        { id: 'one', start: 0, sourceIn: 0, sourceOut: 2_000_000 }),
      createAudioItem('effect', '/b.m4a', { duration: 9_000_000 },
        { id: 'two', start: 1_000_000, sourceIn: 0, sourceOut: 2_000_000 }),
      createAudioItem('effect', '/c.m4a', { duration: 9_000_000 },
        { id: 'three', start: 3_500_000, sourceIn: 0, sourceOut: 1_000_000 }),
    ]
    const spans = musicSpansFor(project, resolve)
    expect(spans.map((span) => span.lane)).toEqual([0, 1, 0])
    expect(laneCountOf(spans)).toBe(2)
  })

  it('resolves added sound as audio, never as a clip', () => {
    const project = fixture()
    project.audio = [
      createAudioItem('music', '/song.m4a', { duration: 9_000_000 },
        { id: 'song', start: 0, sourceIn: 0, sourceOut: 1_000_000 }),
    ]
    const kinds: string[] = []
    musicSpansFor(project, (source, context) => {
      kinds.push(context.kind)
      return String(source)
    })
    expect(kinds).toEqual(['audio'])
  })

  it('names a sound the host cannot resolve instead of exporting a quieter film', () => {
    const project = fixture()
    project.audio = [createAudioItem('music', 42, { duration: 1_000_000 }, { id: 'song' })]
    const problems: string[] = []
    musicSpansFor(project, resolve, problems)
    expect(problems).toEqual(['audio song: the host could not resolve its source'])
  })
})

describe('the clip sequence the device fixture uses', () => {
  it('is placed by the same arithmetic the clip loop inserts audio with', () => {
    /*
      Not a test of this module — a guard on the assumption underneath the split.

      Clip audio is inserted beside its video, so nothing here places it. But the
      compiled mix still has to agree about where each clip sits, or the music
      this module *does* place would be lined up against a different timeline
      from the one the clips actually occupy.
    */
    const program = compileAudioMixProgram(fixture())
    expect(program.spans.map((span) => [span.startUs, span.endUs])).toEqual([
      [0, 1_500_000],
      [1_500_000, 2_500_000],
      [2_500_000, 4_500_000],
      [4_500_000, 5_500_000],
    ])
  })
})
