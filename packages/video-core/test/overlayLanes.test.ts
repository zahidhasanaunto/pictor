import { describe, expect, it } from 'vitest'
import {
  assignOverlayLanes,
  overlayEndUs,
  overlayLaneCount,
  spanContains,
  spansOverlap,
} from '../src/overlayLanes'
import type { VideoOverlay } from '../src/types'

/**
 * Lanes, and the half-open span they are computed from.
 *
 * The cases that matter are the adjacent ones — where a closed-interval test
 * and a half-open one disagree by a single microsecond — and the ones where a
 * differently-ordered array must still produce the same picture.
 */

const ov = (id: string, start: number, duration: number, type = 'text'): VideoOverlay =>
  ({
    id,
    type,
    start,
    duration,
    transform: { x: 0.5, y: 0.5, scale: 1, rotation: 0 },
    opacity: 1,
    data: { spans: [{ text: id }], align: 'center', maxWidth: 0.8 },
  }) as VideoOverlay

const lanesOf = (list: VideoOverlay[]) =>
  assignOverlayLanes(list, { type: 'text' }).map((l) => [l.overlayId, l.lane] as const)

describe('half-open spans', () => {
  it('reports the exclusive end', () => {
    expect(overlayEndUs(ov('a', 1_000_000, 500_000))).toBe(1_500_000)
  })

  it('does not consider touching spans to overlap', () => {
    // The distinction the format stores a duration for. A closed test would
    // report a one-microsecond collision at every join between captions.
    expect(spansOverlap({ start: 0, duration: 1_000 }, { start: 1_000, duration: 1_000 })).toBe(false)
  })

  it('considers a one-microsecond intersection an overlap', () => {
    expect(spansOverlap({ start: 0, duration: 1_001 }, { start: 1_000, duration: 1_000 })).toBe(true)
  })

  it('contains its start and excludes its end', () => {
    const span = { startUs: 1_000, endUs: 2_000 }
    expect(spanContains(span, 999)).toBe(false)
    expect(spanContains(span, 1_000)).toBe(true)
    expect(spanContains(span, 1_999)).toBe(true)
    expect(spanContains(span, 2_000)).toBe(false)
  })
})

describe('lane assignment', () => {
  it('keeps everything in lane 0 when nothing overlaps', () => {
    expect(lanesOf([ov('a', 0, 1_000), ov('b', 1_000, 1_000), ov('c', 2_000, 1_000)])).toEqual([
      ['a', 0],
      ['b', 0],
      ['c', 0],
    ])
  })

  it('shares a lane between exactly adjacent overlays', () => {
    // `[0,1000)` then `[1000,2000)`: one caption at every instant, one row.
    expect(lanesOf([ov('a', 0, 1_000), ov('b', 1_000, 5_000)])).toEqual([
      ['a', 0],
      ['b', 0],
    ])
  })

  it('stacks overlapping overlays', () => {
    expect(lanesOf([ov('a', 0, 5_000), ov('b', 1_000, 5_000), ov('c', 2_000, 5_000)])).toEqual([
      ['a', 0],
      ['b', 1],
      ['c', 2],
    ])
  })

  it('reuses a lane once its occupant has ended', () => {
    // `c` starts after `a` finishes, so it goes back to lane 0 rather than
    // opening a third row nothing needs.
    expect(lanesOf([ov('a', 0, 2_000), ov('b', 1_000, 9_000), ov('c', 3_000, 1_000)])).toEqual([
      ['a', 0],
      ['b', 1],
      ['c', 0],
    ])
  })

  it('gives the same answer however the array was ordered', () => {
    /*
      The property the whole rule exists for. An undo, a reload or a retime can
      reorder `project.overlays` without changing what is drawn — and if lanes
      followed array order, the bar under someone's finger would change identity
      for reasons invisible in the document.
    */
    const forward = [ov('a', 0, 5_000), ov('b', 1_000, 5_000), ov('c', 2_000, 5_000)]
    const shuffled = [forward[2]!, forward[0]!, forward[1]!]
    const byId = (r: readonly (readonly [string, number])[]) =>
      [...r].sort((x, y) => x[0].localeCompare(y[0]))
    expect(byId(lanesOf(shuffled))).toEqual(byId(lanesOf(forward)))
  })

  it('breaks a simultaneous start by project position, not by chance', () => {
    const list = [ov('first', 1_000, 5_000), ov('second', 1_000, 5_000)]
    expect(lanesOf(list)).toEqual([
      ['first', 0],
      ['second', 1],
    ])
  })

  it('returns overlays in timeline order regardless of lane', () => {
    // Traversal follows time. A screen reader moving through captions is moving
    // through the timeline, not down a column of rows.
    const list = [ov('late', 9_000, 1_000), ov('early', 0, 5_000), ov('mid', 1_000, 5_000)]
    expect(assignOverlayLanes(list).map((l) => l.overlayId)).toEqual(['early', 'mid', 'late'])
  })

  it('ignores overlays of another type', () => {
    const list = [ov('t', 0, 5_000), ov('s', 0, 5_000, 'sticker')]
    expect(lanesOf(list)).toEqual([['t', 0]])
    // Without the filter they would collide and open a second lane.
    expect(overlayLaneCount(assignOverlayLanes(list, { type: 'text' }))).toBe(1)
  })

  it('counts lanes, and reports none for nothing', () => {
    expect(overlayLaneCount([])).toBe(0)
    expect(overlayLaneCount(assignOverlayLanes([ov('a', 0, 5_000), ov('b', 1_000, 5_000)]))).toBe(2)
  })

  it('lets an empty span share a lane, because it occupies no instant', () => {
    /*
      `[1000, 1000)` contains nothing, so it does not overlap `[1000, 2000)` and
      correctly shares lane 0 — it is not drawn at any instant, so it cannot
      collide with anything at any instant.

      Not reachable through the reducer, which enforces a minimum span, but a
      hand-authored document can carry one and it must not wedge the layout into
      a lane nothing occupies.
    */
    expect(lanesOf([ov('z', 1_000, 0), ov('a', 1_000, 1_000)])).toEqual([
      ['z', 0],
      ['a', 0],
    ])
  })
})

/**
 * Save and reopen must reproduce the same picture.
 *
 * Lanes are computed rather than stored, so the guarantee is that the *inputs*
 * survive a round trip and the rule is a function of them. Both halves are
 * needed: a serializer that dropped a duration would produce different lanes
 * from identical-looking spans, and a lane rule that consulted anything outside
 * the spans would produce different lanes from identical inputs.
 */
describe('a round trip reproduces spans and lanes', () => {
  const project = async () => {
    const { createVideoProject } = await import('../src/index')
    const base = createVideoProject({ size: { width: 1080, height: 1920 } })
    return {
      ...base,
      overlays: [
        ov('first', 0, 2_000_000),
        ov('mid-a', 3_000_000, 3_000_000),
        ov('mid-b', 5_000_000, 3_000_000),
        ov('seam', 9_000_000, 2_000_000),
        ov('adjacent', 11_000_000, 1_000_000),
      ],
    }
  }

  it('preserves every span exactly', async () => {
    const { serializeVideo, deserializeVideo } = await import('../src/index')
    const before = await project()
    const after = deserializeVideo(serializeVideo(before))
    expect(after.overlays.map((o) => [o.id, o.start, o.duration])).toEqual(
      before.overlays.map((o) => [o.id, o.start, o.duration]),
    )
  })

  it('produces identical lanes after reopening', async () => {
    const { serializeVideo, deserializeVideo } = await import('../src/index')
    const before = await project()
    const after = deserializeVideo(serializeVideo(before))
    expect(assignOverlayLanes(after.overlays, { type: 'text' })).toEqual(
      assignOverlayLanes(before.overlays, { type: 'text' }),
    )
  })

  it('produces identical lanes after a reopen that reordered the array', async () => {
    /*
      The failure this is really about. A round trip is free to hand back the
      overlays in a different order — a migration, a map, a merge — and the
      drawn result must not move. Lanes computed from paint order would.
    */
    const { serializeVideo, deserializeVideo } = await import('../src/index')
    const before = await project()
    const after = deserializeVideo(serializeVideo(before))
    const shuffled = { ...after, overlays: [...after.overlays].reverse() }

    const key = (l: { overlayId: string; lane: number }) => `${l.overlayId}:${l.lane}`
    expect(assignOverlayLanes(shuffled.overlays, { type: 'text' }).map(key).sort()).toEqual(
      assignOverlayLanes(before.overlays, { type: 'text' }).map(key).sort(),
    )
  })
})
