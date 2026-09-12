import { describe, expect, it } from 'vitest'
import {
  MUSIC_CLIPS,
  MUSIC_END,
  MUSIC_OVERLAP,
  MUSIC_SEAMS,
  MUSIC_SPANS,
} from '../src/media/musicAcceptanceSpans'
import { assignAudioLanes, compileAudioMixProgram, gainAt } from '@pictor-sdk/video-core'
import { createMusicAcceptanceProject } from '../src/media/musicAcceptanceFixture'

/**
 * The acceptance document must contain the cases the gate names.
 *
 * This is the last gate before Music is called complete, and its report is the
 * only thing anyone reads afterwards. A run against a document arranged
 * differently from its description would report on cases nobody exercised.
 */

describe('the clips', () => {
  it('covers audible, silent and speed-changed', () => {
    expect(MUSIC_CLIPS.filter((c) => c.hasAudio)).toHaveLength(2)
    expect(MUSIC_CLIPS.filter((c) => !c.hasAudio)).toHaveLength(1)
    const speeds = MUSIC_CLIPS.map((c) => c.speed)
    expect(new Set(speeds).size).toBe(3)
    expect(speeds).toContain(0.5)
  })

  it('declares hasAudio on every clip rather than leaving it to a default', () => {
    // Undeclared means "audible" to the mix compiler, so an omission is not a
    // missing annotation — it is a claim, and a wrong one for the silent clip.
    for (const c of MUSIC_CLIPS) expect(typeof c.hasAudio).toBe('boolean')
  })

  it('places seams where speed puts them, not where source duration would', () => {
    expect(MUSIC_SEAMS).toEqual([10_000_000, 13_000_000, 33_000_000])
    expect(MUSIC_END).toBe(33_000_000)
  })
})

describe('the sounds', () => {
  it('has one spanning both seams at a volume that is not full', () => {
    const bed = MUSIC_SPANS.find((s) => s.key === 'bed')!
    expect(bed.start).toBe(0)
    expect(bed.start + (bed.sourceOut - bed.sourceIn)).toBeGreaterThan(13_000_000)
    // A gain of 1 would let a stage that dropped it pass unnoticed.
    expect(bed.gain).toBeGreaterThan(0)
    expect(bed.gain).toBeLessThan(1)
    expect(bed.fadeIn).toBeGreaterThan(0)
    expect(bed.fadeOut).toBeGreaterThan(0)
  })

  it('has a second sound overlapping the first, so summation is observable', () => {
    // One sound can demonstrate neither summation nor saturation.
    const lanes = assignAudioLanes(createMusicAcceptanceProject().audio)
    expect(lanes).toHaveLength(2)
    expect(new Set(lanes.map((l) => l.lane)).size).toBe(2)
  })

  it('puts a seam inside the overlap', () => {
    /*
      The frame worth listening to: both sounds playing while the picture
      changes decoder. A seam outside the overlap would test the two things
      separately and neither together.
    */
    expect(MUSIC_OVERLAP.fromUs).toBeLessThan(10_000_000)
    expect(MUSIC_OVERLAP.toUs).toBeGreaterThan(10_000_000)
  })

  it('keeps every sound inside its own source', () => {
    for (const s of MUSIC_SPANS) {
      expect(s.sourceOut).toBeLessThanOrEqual(s.sourceDurationUs)
      expect(s.sourceIn).toBeGreaterThanOrEqual(0)
    }
  })
})

describe('what the mix makes of it', () => {
  const program = compileAudioMixProgram(createMusicAcceptanceProject())

  it('carries the silent clip as silence that still occupies its span', () => {
    const silent = program.spans.find((s) => s.silent && s.source === null)!
    expect(silent).toBeDefined()
    expect(silent.endUs).toBeGreaterThan(silent.startUs)
  })

  it('asks to decode exactly the audible clips and both sounds', () => {
    const decodable = program.spans.filter((s) => !s.silent).length
    // Two audible clips, two music items.
    expect(decodable).toBe(4)
  })

  it('sums above either sound alone where they overlap', () => {
    /*
      Read through `gainAt`, which is the only definition of what a volume and a
      ramp do. A test that recomputed the ramps here would pass against its own
      arithmetic rather than against the mix.
    */
    const at = 11_000_000
    const bed = program.spans.find((s) => s.id === 'music_bed')!
    const accent = program.spans.find((s) => s.id === 'music_accent')!
    const bedGain = gainAt(bed, at as never)
    const accentGain = gainAt(accent, at as never)
    expect(bedGain).toBeGreaterThan(0)
    expect(accentGain).toBeGreaterThan(0)
    expect(bedGain + accentGain).toBeGreaterThan(Math.max(bedGain, accentGain))
  })
})
