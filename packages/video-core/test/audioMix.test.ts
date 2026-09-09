import { describe, expect, it } from 'vitest'
import {
  AUDIO_MIX_RULE,
  compileAudioMixProgram,
  createVideoClip,
  createVideoProject,
  gainAt,
  AUDIO_DECLICK_US,
  validateAudioMixProgram,
  VIDEO_AUDIO_MIX_VERSION,
  type AudioItem,
  type AudioMixProgram,
  type VideoClip,
  type VideoProject,
} from '../src'

/**
 * The mix plan, and the definitions it exists to fix in one place.
 *
 * Boundaries are probed at **±1 audio sample** rather than at round numbers:
 * a plan that is right at 1.000 s and wrong 22 µs later is wrong, and only a
 * sample-resolution probe catches an interval that is closed where it should be
 * half-open.
 */

/** One sample at 44.1 kHz, to the nearest microsecond. */
const SAMPLE = Math.round(1_000_000 / 44_100)

const clip = (id: string, over: Partial<VideoClip> = {}): VideoClip =>
  createVideoClip(
    'video',
    { id },
    { duration: 10_000_000, size: { width: 100, height: 100 }, fps: 30 },
    { id, sourceIn: 0, sourceOut: 2_000_000, ...over },
  )

const audio = (id: string, over: Partial<AudioItem> = {}): AudioItem => ({
  id,
  kind: 'music',
  source: { id },
  metadata: { duration: 30_000_000 },
  start: 0,
  sourceIn: 0,
  sourceOut: 1_000_000,
  gain: 1,
  ...over,
})

const projectOf = (
  clips: VideoClip[],
  items: AudioItem[] = [],
  over: Partial<VideoProject> = {},
): VideoProject => ({ ...createVideoProject(), clips, audio: items, ...over })

const spanOf = (program: AudioMixProgram, id: string) => program.spans.find((s) => s.id === id)!

describe('the plan is portable and self-describing', () => {
  it('stamps its schema and its mixing rule', () => {
    const program = compileAudioMixProgram(projectOf([clip('a')]))
    expect(program.version).toBe(VIDEO_AUDIO_MIX_VERSION)
    // Summed then saturated, stated in the document rather than assumed by a
    // backend that could reasonably have chosen averaging.
    expect(program.rule).toBe(AUDIO_MIX_RULE)
    expect(AUDIO_MIX_RULE).toBe('sum-then-saturate')
  })

  it('carries no project semantics a backend would have to interpret', () => {
    const program = compileAudioMixProgram(
      projectOf([clip('a')], [audio('m', { kind: 'voice' })]),
    )
    const json = JSON.stringify(program)
    // No kind, no duration policy, no metadata: placements and gains only.
    expect(json).not.toMatch(/"kind"|durationPolicy|"metadata"|sourceOut":\s*null/)
    for (const span of program.spans) {
      expect(Object.keys(span).sort()).toEqual(
        ['endUs', 'gain', 'id', 'ramps', 'silent', 'source', 'sourceInUs', 'sourceOutUs', 'speed', 'startUs'].sort(),
      )
    }
  })

  it('validates a plan it produced', () => {
    expect(
      validateAudioMixProgram(compileAudioMixProgram(projectOf([clip('a')], [audio('m')]))),
    ).toEqual([])
  })

  it('does not read the organisational label', () => {
    const asMusic = compileAudioMixProgram(projectOf([clip('a')], [audio('m', { kind: 'music' })]))
    const asVoice = compileAudioMixProgram(projectOf([clip('a')], [audio('m', { kind: 'voice' })]))
    const asEffect = compileAudioMixProgram(projectOf([clip('a')], [audio('m', { kind: 'effect' })]))
    // Ducking is not designed yet; inferring behaviour from these would be
    // designing it by accident.
    expect(asVoice).toEqual(asMusic)
    expect(asEffect).toEqual(asMusic)
  })
})

describe('clip audio, muted clips and audio-less clips', () => {
  it('gives every clip a span, in timeline order', () => {
    const program = compileAudioMixProgram(projectOf([clip('a'), clip('b'), clip('c')]))
    expect(program.spans.map((s) => s.id)).toEqual(['a', 'b', 'c'])
    expect(program.spans[0]!.startUs).toBe(0)
    expect(program.spans[1]!.startUs).toBe(program.spans[0]!.endUs)
  })

  it('marks a muted clip silent but keeps its place', () => {
    const program = compileAudioMixProgram(projectOf([clip('a', { muted: true }), clip('b')]))
    const a = spanOf(program, 'a')
    expect(a.silent).toBe(true)
    expect(a.source).toBeNull()
    // The place is kept, so everything after it stays where the compiler put it.
    expect(a.endUs).toBe(2_000_000)
    expect(spanOf(program, 'b').startUs).toBe(2_000_000)
  })

  it('marks a source with no audio silent', () => {
    // Metadata is the third argument, not an override: passing it in `over`
    // silently kept the default and the clip looked audible.
    const noAudio = createVideoClip(
      'video',
      { id: 'a' },
      { duration: 10_000_000, size: { width: 100, height: 100 }, fps: 30, hasAudio: false },
      { id: 'a', sourceIn: 0, sourceOut: 2_000_000 },
    )
    expect(spanOf(compileAudioMixProgram(projectOf([noAudio])), 'a').silent).toBe(true)
  })

  it('carries the clip trim and speed through', () => {
    const program = compileAudioMixProgram(
      projectOf([clip('a', { sourceIn: 3_000_000, sourceOut: 5_000_000, speed: 2 })]),
    )
    const a = spanOf(program, 'a')
    expect(a.sourceInUs).toBe(3_000_000)
    expect(a.sourceOutUs).toBe(5_000_000)
    expect(a.speed).toBe(2)
    // Two seconds of source at 2x occupies one second of timeline.
    expect(a.endUs - a.startUs).toBe(1_000_000)
  })
})

describe('placement, trims and moves', () => {
  it('places an item where the document puts it', () => {
    const program = compileAudioMixProgram(
      projectOf([clip('a')], [audio('m', { start: 500_000, sourceOut: 1_000_000 })]),
    )
    const m = spanOf(program, 'm')
    expect(m.startUs).toBe(500_000)
    expect(m.endUs).toBe(1_500_000)
  })

  it('clips an item that begins before zero, and moves its source offset with it', () => {
    const program = compileAudioMixProgram(
      projectOf([clip('a')], [audio('m', { start: -400_000, sourceIn: 1_000_000, sourceOut: 2_000_000 })]),
    )
    const m = spanOf(program, 'm')
    expect(m.startUs).toBe(0)
    expect(m.endUs).toBe(600_000)
    // The part actually under the timeline, not the start of the file.
    expect(m.sourceInUs).toBe(1_400_000)
    expect(m.sourceOutUs).toBe(2_000_000)
  })

  it('trims an item running past the end under the sequence policy', () => {
    const program = compileAudioMixProgram(
      projectOf([clip('a')], [audio('m', { sourceOut: 30_000_000 })], { durationPolicy: 'sequence' }),
    )
    expect(program.durationUs).toBe(2_000_000)
    expect(spanOf(program, 'm').endUs).toBe(2_000_000)
    expect(validateAudioMixProgram(program)).toEqual([])
  })

  it('keeps it whole under the extend policy', () => {
    const program = compileAudioMixProgram(
      projectOf([clip('a')], [audio('m', { sourceOut: 6_000_000 })], { durationPolicy: 'extend' }),
    )
    expect(program.durationUs).toBe(6_000_000)
    expect(spanOf(program, 'm').endUs).toBe(6_000_000)
  })

  it('drops an item entirely outside the timeline rather than emitting an empty span', () => {
    const program = compileAudioMixProgram(
      projectOf([clip('a')], [audio('m', { start: 9_000_000 })], { durationPolicy: 'sequence' }),
    )
    expect(program.spans.map((s) => s.id)).toEqual(['a'])
  })
})

describe('overlaps and gaps', () => {
  it('keeps overlapping items as separate spans', () => {
    const program = compileAudioMixProgram(
      projectOf(
        [clip('a')],
        [audio('m1', { start: 0, sourceOut: 1_500_000 }), audio('m2', { start: 1_000_000, sourceOut: 1_000_000 })],
      ),
    )
    // Summed at the overlap; nothing here decides which one wins, because
    // neither does.
    expect(program.spans.map((s) => s.id)).toEqual(['a', 'm1', 'm2'])
    expect(spanOf(program, 'm1').endUs).toBeGreaterThan(spanOf(program, 'm2').startUs)
  })

  it('leaves a gap between items as genuinely nothing', () => {
    const program = compileAudioMixProgram(
      projectOf([clip('a')], [audio('m1', { sourceOut: 500_000 }), audio('m2', { start: 1_200_000 })]),
    )
    const at = (t: number) =>
      program.spans.filter((s) => t >= s.startUs && t < s.endUs && !s.silent).map((s) => s.id)
    expect(at(600_000)).toEqual(['a'])
    expect(at(1_300_000)).toEqual(['a', 'm2'])
  })
})

describe('gain and fades', () => {
  it('applies gain 0, 0.5 and 1 as linear amplitude', () => {
    for (const gain of [0, 0.5, 1]) {
      const program = compileAudioMixProgram(projectOf([clip('a')], [audio('m', { gain })]))
      expect(gainAt(spanOf(program, 'm'), 500_000)).toBeCloseTo(gain, 9)
    }
  })

  it('ramps a fade-in linearly from zero to full', () => {
    const program = compileAudioMixProgram(
      projectOf([clip('a')], [audio('m', { fadeIn: 400_000 })]),
    )
    const m = spanOf(program, 'm')
    expect(gainAt(m, 0)).toBeCloseTo(0, 9)
    expect(gainAt(m, 200_000)).toBeCloseTo(0.5, 9)
    expect(gainAt(m, 400_000)).toBeCloseTo(1, 9)
    expect(gainAt(m, 700_000)).toBeCloseTo(1, 9)
  })

  it('ramps a fade-out linearly to zero at the end', () => {
    const program = compileAudioMixProgram(
      projectOf([clip('a')], [audio('m', { fadeOut: 400_000 })]),
    )
    const m = spanOf(program, 'm')
    expect(gainAt(m, 500_000)).toBeCloseTo(1, 9)
    expect(gainAt(m, 800_000)).toBeCloseTo(0.5, 9)
    // The end is exclusive, so the last audible sample is just before it.
    expect(gainAt(m, 1_000_000 - SAMPLE)).toBeLessThan(0.05)
  })

  it('multiplies gain into the ramps rather than replacing it', () => {
    const program = compileAudioMixProgram(
      projectOf([clip('a')], [audio('m', { gain: 0.5, fadeIn: 400_000 })]),
    )
    expect(gainAt(spanOf(program, 'm'), 200_000)).toBeCloseTo(0.25, 9)
  })

  it('clamps a fade longer than the item to the item', () => {
    const program = compileAudioMixProgram(
      projectOf([clip('a')], [audio('m', { sourceOut: 500_000, fadeIn: 2_000_000 })]),
    )
    const m = spanOf(program, 'm')
    // A two-second fade on a half-second sound is a half-second fade, not a
    // ramp that never reaches full.
    expect(m.ramps[0]!.toUs).toBe(500_000)
    // Read just before the de-click, which owns the last 5 ms: the question
    // here is whether the fade reached full, not what the edge ramp does.
    expect(gainAt(m, 500_000 - AUDIO_DECLICK_US)).toBeCloseTo(0.99, 6)
    expect(validateAudioMixProgram(program)).toEqual([])
  })

  it('multiplies overlapping fades, so a short item never reaches full', () => {
    const program = compileAudioMixProgram(
      projectOf([clip('a')], [audio('m', { sourceOut: 1_000_000, fadeIn: 800_000, fadeOut: 800_000 })]),
    )
    const m = spanOf(program, 'm')
    // Two declared fades, plus the two de-click ramps every non-silent span
    // carries; the fades are first because they are what the document said.
    expect(m.ramps).toHaveLength(4)
    expect(m.ramps.slice(0, 2).map((r) => r.toUs - r.fromUs)).toEqual([800_000, 800_000])
    // At the midpoint both fades are partly through: 0.625 * 0.625.
    expect(gainAt(m, 500_000)).toBeCloseTo(0.625 * 0.625, 6)
    // And nowhere does it reach 1, which is what "fade in and out" means when
    // there is not room for both.
    let peak = 0
    for (let t = 0; t < 1_000_000; t += 10_000) peak = Math.max(peak, gainAt(m, t))
    expect(peak).toBeLessThan(1)
  })

  it('keeps every ramp inside its own span', () => {
    const program = compileAudioMixProgram(
      projectOf(
        [clip('a')],
        [audio('m', { start: -300_000, sourceOut: 1_000_000, fadeIn: 500_000, fadeOut: 500_000 })],
      ),
    )
    expect(validateAudioMixProgram(program)).toEqual([])
  })
})

describe('boundaries, at one audio sample', () => {
  const program = compileAudioMixProgram(
    projectOf([clip('a'), clip('b')], [audio('m', { start: 1_000_000, sourceOut: 1_000_000 })]),
  )

  it('is half-open, so an item ending where another starts does not overlap', () => {
    const m = spanOf(program, 'm')
    expect(gainAt(m, m.startUs - SAMPLE)).toBe(0)
    // Zero exactly at the edge is the de-click ramp, not inactivity: one
    // sample in, the span is contributing.
    expect(gainAt(m, m.startUs + SAMPLE)).toBeGreaterThan(0)
    expect(gainAt(m, m.endUs - SAMPLE)).toBeGreaterThan(0)
    // Exclusive at the end: the sample at `endUs` belongs to whatever is next.
    expect(gainAt(m, m.endUs)).toBe(0)
  })

  it('hands over between clips at exactly one sample', () => {
    const a = spanOf(program, 'a')
    const b = spanOf(program, 'b')
    expect(a.endUs).toBe(b.startUs)
    expect(gainAt(a, a.endUs - SAMPLE)).toBeGreaterThan(0)
    expect(gainAt(a, a.endUs)).toBe(0)
    expect(gainAt(b, b.startUs + SAMPLE)).toBeGreaterThan(0)
  })

  it('counts exactly one clip contribution at every probed instant', () => {
    for (let t = 0; t < program.durationUs; t += SAMPLE * 997) {
      const clips = program.spans.filter(
        (s) => (s.id === 'a' || s.id === 'b') && t >= s.startUs && t < s.endUs,
      )
      expect(clips).toHaveLength(1)
    }
  })
})

describe('de-click ramps', () => {
  const at = (span: ReturnType<typeof spanOf>, us: number) => gainAt(span, us)

  it('ramps every non-silent span from and to zero over 5 ms', () => {
    const program = compileAudioMixProgram(projectOf([clip('a'), clip('b')]))
    const a = spanOf(program, 'a')
    expect(at(a, a.startUs)).toBe(0)
    expect(at(a, a.startUs + AUDIO_DECLICK_US / 2)).toBeCloseTo(0.5, 6)
    expect(at(a, a.startUs + AUDIO_DECLICK_US)).toBeCloseTo(1, 6)
    expect(at(a, a.endUs - AUDIO_DECLICK_US)).toBeCloseTo(1, 6)
    expect(at(a, a.endUs - AUDIO_DECLICK_US / 2)).toBeCloseTo(0.5, 6)
  })

  it('leaves the middle of a span at full gain', () => {
    const program = compileAudioMixProgram(projectOf([clip('a')]))
    const a = spanOf(program, 'a')
    expect(at(a, (a.startUs + a.endUs) / 2)).toBeCloseTo(1, 6)
  })

  it('gives silent spans no ramp, because there is nothing to click', () => {
    const muted = createVideoClip(
      'video',
      { file: 'x' },
      { duration: 10_000_000, size: { width: 100, height: 100 }, fps: 30 },
      { id: 'm', sourceIn: 0, sourceOut: 1_000_000, muted: true },
    )
    const program = compileAudioMixProgram(projectOf([muted]))
    expect(spanOf(program, 'm').ramps).toHaveLength(0)
  })

  it('halves the ramps rather than overlapping them on a short span', () => {
    const short = createVideoClip(
      'video',
      { file: 'x' },
      { duration: 10_000_000, size: { width: 100, height: 100 }, fps: 30 },
      { id: 's', sourceIn: 0, sourceOut: 6_000 },
    )
    const program = compileAudioMixProgram(projectOf([short]))
    const s = spanOf(program, 's')
    expect(s.endUs - s.startUs).toBe(6_000)
    // Each ramp gets half the span, so they meet rather than overlap and the
    // peak is reached exactly once.
    expect(at(s, s.startUs + 3_000)).toBeCloseTo(1, 6)
    expect(at(s, s.startUs)).toBe(0)
    for (let t = s.startUs; t < s.endUs; t += 100) expect(at(s, t)).toBeLessThanOrEqual(1)
  })

  it('multiplies with an explicit fade rather than replacing it', () => {
    const program = compileAudioMixProgram(
      projectOf([clip('a')], [audio('m', { start: 0, sourceOut: 1_000_000, fadeIn: 100_000 })]),
    )
    const m = spanOf(program, 'm')
    // Halfway through the de-click and 2.5/100 through the fade: both apply.
    const g = at(m, m.startUs + AUDIO_DECLICK_US / 2)
    expect(g).toBeCloseTo(1 * 0.5 * (2_500 / 100_000), 6)
  })

  it('ramps an audio item only at its own edges, not at clip seams it spans', () => {
    const program = compileAudioMixProgram(
      projectOf([clip('a'), clip('b')], [audio('m', { start: 1_000_000, sourceOut: 2_000_000 })]),
    )
    const m = spanOf(program, 'm')
    const seam = spanOf(program, 'a').endUs
    expect(m.startUs).toBeLessThan(seam)
    expect(m.endUs).toBeGreaterThan(seam)
    // Continuous across the seam: a music bed is one span and does not know
    // the clips underneath it changed.
    expect(at(m, seam - 1)).toBeCloseTo(1, 6)
    expect(at(m, seam)).toBeCloseTo(1, 6)
    expect(at(m, seam + 1)).toBeCloseTo(1, 6)
  })

  it('does not move any span start, end or source window', () => {
    const project = projectOf([clip('a'), clip('b')], [audio('m', { start: 500_000 })])
    const program = compileAudioMixProgram(project)
    for (const span of program.spans) {
      expect(span.endUs - span.startUs).toBeGreaterThan(0)
      expect(span.sourceOutUs - span.sourceInUs).toBeGreaterThanOrEqual(0)
    }
    const a = spanOf(program, 'a')
    const b = spanOf(program, 'b')
    expect(a.endUs).toBe(b.startUs)
    expect(validateAudioMixProgram(program)).toEqual([])
  })
})

/**
 * Sources that carry no audio track.
 *
 * A three-clip export where one source was video-only failed at the encoding
 * stage with nothing on screen but "something went wrong". The video side was
 * blameless — all three shards encoded and their formats were byte-identical.
 * The document had asked for audio that did not exist: `hasAudio` was left
 * undeclared, and the line below reads only `hasAudio === false`, so the clip
 * compiled as an audible span, resolved to a URI, and the backend was told to
 * decode a track the file does not contain.
 *
 * The strictness is deliberate and stays. Treating an *undeclared* field as
 * "no audio" would silence every host that simply does not populate it, which
 * is a far worse failure than the one it would prevent — silent output nobody
 * asked for, with no error to explain it. Declaring is the host's job.
 *
 * These cases are the reproduction matrix, kept as data rather than as device
 * runs: position, speed and count are all decided by that one line, so a table
 * covers them where nine release builds would only have confirmed it slowly.
 */
describe('a source with no audio track', () => {
  const silent = (id: string, over: Partial<VideoClip> = {}): VideoClip =>
    createVideoClip(
      'video',
      { id },
      { duration: 10_000_000, size: { width: 100, height: 100 }, fps: 30, hasAudio: false },
      { id, sourceIn: 0, sourceOut: 2_000_000, ...over },
    )

  /** What a backend has to resolve: the spans it is expected to decode. */
  const decodable = (project: VideoProject) =>
    compileAudioMixProgram(project)
      .spans.filter((s) => !s.silent)
      .map((s) => s.id)

  it('compiles to a silent span with no source to resolve', () => {
    const program = compileAudioMixProgram(projectOf([silent('quiet')]))
    expect(program.spans).toHaveLength(1)
    const span = program.spans[0]!
    expect(span.silent).toBe(true)
    expect(span.source).toBeNull()
    expect(span.ramps).toEqual([])
    // Zeroed, not carried: a window into audio that is not there.
    expect(span.sourceInUs).toBe(0)
    expect(span.sourceOutUs).toBe(0)
  })

  it('still occupies its span, so nothing after it moves', () => {
    /*
      The whole point of a silent span rather than an omitted one. If a silent
      clip contributed no span, every later span would slide earlier by its
      length and the audio would drift out of sync with the picture.
    */
    const withAudio = compileAudioMixProgram(projectOf([clip('a'), clip('b'), clip('c')]))
    const withSilent = compileAudioMixProgram(projectOf([clip('a'), silent('b'), clip('c')]))
    expect(withSilent.durationUs).toBe(withAudio.durationUs)
    expect(withSilent.spans.map((s) => [s.startUs, s.endUs])).toEqual(
      withAudio.spans.map((s) => [s.startUs, s.endUs]),
    )
  })

  for (const speed of [0.5, 1, 2]) {
    it(`needs no audio track at ${speed}×`, () => {
      // Speed re-times the picture through a generated track on the video side;
      // it must never turn a silent span back into one that wants decoding.
      const program = compileAudioMixProgram(projectOf([silent('quiet', { speed })]))
      expect(program.spans[0]!.silent).toBe(true)
      expect(program.spans[0]!.speed).toBe(speed)
      expect(validateAudioMixProgram(program)).toEqual([])
    })
  }

  for (const [where, clips] of [
    ['first', [silent('s'), clip('a'), clip('b')]],
    ['in the middle', [clip('a'), silent('s'), clip('b')]],
    ['last', [clip('a'), clip('b'), silent('s')]],
  ] as const) {
    it(`leaves the audible clips decodable when it is ${where}`, () => {
      expect(decodable(projectOf([...clips]))).toEqual(['a', 'b'])
    })
  }

  it('is indistinguishable from a muted clip that does have audio', () => {
    const muted = compileAudioMixProgram(projectOf([clip('x', { muted: true })])).spans[0]!
    const none = compileAudioMixProgram(projectOf([silent('x')])).spans[0]!
    expect({ ...muted }).toEqual({ ...none })
  })

  it('asks for nothing at all when every clip is silent', () => {
    // The declared policy for an all-silent project: a valid program of silent
    // spans, not an empty one and not a refusal.
    const program = compileAudioMixProgram(projectOf([silent('a'), silent('b'), silent('c')]))
    expect(program.spans).toHaveLength(3)
    expect(program.spans.every((s) => s.silent && s.source === null)).toBe(true)
    expect(validateAudioMixProgram(program)).toEqual([])
    expect(decodable(projectOf([silent('a'), silent('b')]))).toEqual([])
  })

  it('does not silence music laid over it', () => {
    const p = projectOf([silent('a')], [audio('song')])
    expect(decodable(p)).toEqual(['song'])
  })
})
