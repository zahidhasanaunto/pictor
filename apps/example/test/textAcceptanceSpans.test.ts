import { describe, expect, it } from 'vitest'
import {
  ACCEPTANCE_CLIPS,
  ACCEPTANCE_END,
  ACCEPTANCE_SEAMS,
  ACCEPTANCE_SPANS,
} from '../src/media/textAcceptanceSpans'
import { assignOverlayLanes, overlayLaneCount, spanContains } from '@pictor-sdk/video-core'
import type { VideoOverlay } from '@pictor-sdk/video-core'

/**
 * The acceptance document must contain the cases the gate names.
 *
 * This is the last gate before Text is called complete, and its report is the
 * only thing anyone reads afterwards. A run against a document arranged
 * differently from its description would report on cases nobody exercised.
 */

const overlays = ACCEPTANCE_SPANS.map(
  (s) =>
    ({
      id: `text_${s.key}`,
      type: 'text',
      start: s.start,
      duration: s.duration,
      opacity: 1,
      data: {},
    }) as unknown as VideoOverlay,
)
const lanes = assignOverlayLanes(overlays, { type: 'text' })
const laneOf = (key: string) => lanes.find((l) => l.overlayId === `text_${key}`)!

describe('the clips', () => {
  it('uses three different sources', () => {
    const uris = new Set(ACCEPTANCE_CLIPS.map((c) => c.uri))
    expect(uris.size).toBe(3)
  })

  it('mixes speeds, including one that is neither 1 nor a whole number', () => {
    const speeds = ACCEPTANCE_CLIPS.map((c) => c.speed)
    expect(new Set(speeds).size).toBe(3)
    expect(speeds).toContain(0.5)
  })

  it('places seams where speed puts them, not where source duration would', () => {
    /*
      `clipDuration` is `sourceDuration / speed`. Reading the source durations
      alone would put the seams at 10 s and 16 s; a document that agreed with
      that would be testing the bug rather than the behaviour.
    */
    expect(ACCEPTANCE_SEAMS).toEqual([10_000_000, 13_000_000, 33_000_000])
    expect(ACCEPTANCE_END).toBe(33_000_000)
  })
})

describe('the overlays', () => {
  it('has two, both non-blank', () => {
    expect(ACCEPTANCE_SPANS).toHaveLength(2)
    for (const s of ACCEPTANCE_SPANS) expect(s.text.trim().length).toBeGreaterThan(0)
  })

  it('differs in every styling dimension the export must carry', () => {
    const [a, b] = ACCEPTANCE_SPANS
    expect(a!.align).not.toBe(b!.align)
    expect(a!.maxWidth).not.toBe(b!.maxWidth)
    expect(a!.fontSize).not.toBe(b!.fontSize)
    expect(a!.color).not.toBe(b!.color)
    expect(a!.fontWeight).not.toBe(b!.fontWeight)
    expect(a!.decoration).not.toBe(b!.decoration)
  })

  it('gives each a transform that is off-centre, rotated and scaled', () => {
    // An identity transform would let a renderer that ignored the field pass.
    for (const s of ACCEPTANCE_SPANS) {
      expect(s.place.x).not.toBe(0.5)
      expect(s.place.rotation).not.toBe(0)
      expect(s.place.scale).not.toBe(1)
    }
  })

  it('crosses a different seam with each overlay', () => {
    const sunrise = laneOf('sunrise')
    const hills = laneOf('hills')
    expect(spanContains(sunrise, 10_000_000)).toBe(true)
    expect(spanContains(sunrise, 13_000_000)).toBe(false)
    expect(spanContains(hills, 13_000_000)).toBe(true)
    expect(spanContains(hills, 10_000_000)).toBe(false)
  })

  it('overlaps, so ordering and lanes are exercised', () => {
    const sunrise = laneOf('sunrise')
    const hills = laneOf('hills')
    expect(hills.startUs).toBeLessThan(sunrise.endUs)
    expect(sunrise.lane).not.toBe(hills.lane)
    expect(overlayLaneCount(lanes)).toBe(2)
  })

  it('has an overlap window containing a seam-free instant', () => {
    /*
      The overlap is `[11s, 12s)` and the nearest seams are 10 s and 13 s, so
      there is an instant where both overlays are drawn and neither is at a
      decoder boundary — the frame that isolates ordering from seam handling.
    */
    const sunrise = laneOf('sunrise')
    const hills = laneOf('hills')
    const from = Math.max(sunrise.startUs, hills.startUs)
    const to = Math.min(sunrise.endUs, hills.endUs)
    expect(to).toBeGreaterThan(from)
    const mid = Math.round((from + to) / 2)
    expect(spanContains(sunrise, mid)).toBe(true)
    expect(spanContains(hills, mid)).toBe(true)
    expect(ACCEPTANCE_SEAMS).not.toContain(mid)
  })

  it('keeps both overlays inside the project', () => {
    for (const s of ACCEPTANCE_SPANS) {
      expect(s.start + s.duration).toBeLessThanOrEqual(ACCEPTANCE_END)
    }
  })
})

describe('the audio the clips declare', () => {
  it('declares hasAudio on every clip, rather than leaving it to a default', () => {
    // Undeclared means "audible" to `compileAudioMixProgram`, so an omission
    // here is not a missing annotation — it is a claim, and a wrong one for
    // any source without a track.
    for (const c of ACCEPTANCE_CLIPS) expect(typeof c.hasAudio).toBe('boolean')
  })

  it('includes one source with no audio track, so the silent path is covered', () => {
    const silent = ACCEPTANCE_CLIPS.filter((c) => !c.hasAudio)
    expect(silent).toHaveLength(1)
    // `prova`, not the audio-bearing `provasnd` copy that once stood in for it.
    expect(silent[0]!.uri).toMatch(/\/prova$/)
  })
})
