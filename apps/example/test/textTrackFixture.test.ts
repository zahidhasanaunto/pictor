import { describe, expect, it } from 'vitest'
import { FIXTURE_CLIPS, SPANS } from '../src/media/textTrackSpans'
import { assignOverlayLanes, overlayLaneCount, spanContains } from '@pictor-sdk/video-core'
import type { VideoOverlay } from '@pictor-sdk/video-core'

/**
 * The fixture is only useful if it contains the cases it claims.
 *
 * A gate run against a document arranged differently from its description would
 * report on cases nobody checked, and the description is the only thing anyone
 * reads afterwards. So the arrangement is asserted rather than trusted.
 *
 * ## What this does and does not cover
 *
 * The **arrangement** — spans, seams, overlaps, adjacency, lanes — is checked
 * here, from the same tables the builder consumes.
 *
 * The **construction** is not. `createTextTrackFixture` calls
 * `createTextOverlay`, and reaching it pulls `@pictor-sdk/video-text`'s entry point,
 * which loads native Skia at import time and cannot run in Node. That the
 * builder faithfully carries these spans into a document is settled on the
 * device, where every bar reports its own start and duration back.
 */

const SEAM_1 = FIXTURE_CLIPS[0]!.durationUs
const SEAM_2 = SEAM_1 + FIXTURE_CLIPS[1]!.durationUs
const PROJECT_END = FIXTURE_CLIPS.reduce((n, c) => n + c.durationUs, 0)

/** The spans as overlays, for the lane rule. Only timing matters to it. */
const overlays = SPANS.map(
  (s) =>
    ({
      id: `text_${s.id}`,
      type: 'text',
      start: s.start,
      duration: s.duration,
      opacity: 1,
      data: {},
    }) as unknown as VideoOverlay,
)
const lanes = assignOverlayLanes(overlays, { type: 'text' })
const laneOf = (id: string) => lanes.find((l) => l.overlayId === `text_${id}`)!

describe('the clips', () => {
  it('gives two seams, at ten and sixteen seconds', () => {
    // Two, not one: "crosses multiple seams" is a case a two-clip fixture
    // cannot contain at all.
    expect(FIXTURE_CLIPS).toHaveLength(3)
    expect(SEAM_1).toBe(10_000_000)
    expect(SEAM_2).toBe(16_000_000)
  })

  it('runs for twenty-two seconds', () => {
    expect(PROJECT_END).toBe(22_000_000)
  })
})

describe('the overlays cover the cases the gate names', () => {
  it('starts one at the project start', () => {
    expect(laneOf('first').startUs).toBe(0)
  })

  it('ends one exactly at the project end', () => {
    expect(laneOf('last').endUs).toBe(PROJECT_END)
  })

  it('crosses the first seam with one overlay', () => {
    const seam = laneOf('seam')
    expect(seam.startUs).toBeLessThan(SEAM_1)
    expect(seam.endUs).toBeGreaterThan(SEAM_1)
    expect(spanContains(seam, SEAM_1)).toBe(true)
  })

  it('crosses both seams with one overlay', () => {
    const multi = laneOf('multiseam')
    expect(multi.startUs).toBeLessThan(SEAM_1)
    expect(multi.endUs).toBeGreaterThan(SEAM_2)
    expect(spanContains(multi, SEAM_1)).toBe(true)
    expect(spanContains(multi, SEAM_2)).toBe(true)
  })

  it('overlaps two overlays, and gives them different lanes', () => {
    const a = laneOf('mid-a')
    const b = laneOf('mid-b')
    expect(a.endUs).toBeGreaterThan(b.startUs)
    expect(a.lane).not.toBe(b.lane)
  })

  it('places an adjacent overlay that shares a lane', () => {
    /*
      The half-open case. `adjacent` begins at exactly `seam`'s end, so at no
      instant are both on screen and they belong in one row — a staircase here
      would mean the lane rule had quietly become closed-interval.
    */
    const seam = laneOf('seam')
    const adjacent = laneOf('adjacent')
    expect(adjacent.startUs).toBe(seam.endUs)
    expect(adjacent.lane).toBe(seam.lane)
  })

  it('needs exactly two lanes', () => {
    // One more would mean something overlaps that should not; one fewer would
    // mean the overlap case is missing.
    expect(overlayLaneCount(lanes)).toBe(2)
  })

  it('traverses in timeline order', () => {
    expect(lanes.map((l) => l.overlayId)).toEqual([
      'text_first',
      'text_mid-a',
      'text_mid-b',
      'text_seam',
      'text_multiseam',
      'text_adjacent',
      'text_last',
    ])
  })
})

describe('the spans themselves', () => {
  it('gives every overlay distinct, readable text', () => {
    const texts = SPANS.map((s) => s.text)
    expect(new Set(texts).size).toBe(texts.length)
  })

  it('gives every overlay a positive duration', () => {
    for (const s of SPANS) expect(s.duration).toBeGreaterThan(0)
  })

  it('keeps every overlay inside the project', () => {
    // An overlay past the end would never be drawn, and a gate naming it would
    // be measuring nothing.
    for (const s of SPANS) expect(s.start + s.duration).toBeLessThanOrEqual(PROJECT_END)
  })
})
