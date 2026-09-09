import { describe, expect, it } from 'vitest'
import {
  commitOverlaySpan,
  moveOverlaySpan,
  sameSpan,
  trimOverlayEnd,
  trimOverlayStart,
} from '../src/overlayTiming'
import { MIN_CLIP_MICROS } from '../src/timeline'
import { MAX_TIMELINE_MICROS } from '../src/time'
import type { Micros } from '../src/time'

const span = (start: number, duration: number) => ({
  start: start as Micros,
  duration: duration as Micros,
})

describe('moving preserves duration', () => {
  it('moves to where it was asked', () => {
    expect(moveOverlaySpan(span(1_000, 5_000), 9_000)).toEqual(span(9_000, 5_000))
  })

  it('keeps its length at the project start', () => {
    /*
      The case that separates a move from a trim. Dragging an overlay past zero
      must park it at zero with the same length — an overlay that shortened
      itself by hitting a boundary would be a retime that silently edited
      content.
    */
    expect(moveOverlaySpan(span(1_000, 5_000), -50_000)).toEqual(span(0, 5_000))
  })

  it('keeps its length at the far end', () => {
    const s = moveOverlaySpan(span(0, 5_000), MAX_TIMELINE_MICROS)
    expect(s.duration).toBe(5_000)
    expect(s.start + s.duration).toBe(MAX_TIMELINE_MICROS)
  })

  it('refuses a non-finite target rather than clamping it', () => {
    expect(moveOverlaySpan(span(1_000, 5_000), NaN)).toEqual(span(1_000, 5_000))
  })

  it('rounds to whole microseconds', () => {
    // Media time is integer; a fractional start would round differently in two
    // places later.
    expect(moveOverlaySpan(span(0, 5_000), 1_234.6).start).toBe(1_235)
  })
})

describe('trimming the start edge, with the end fixed', () => {
  it('shortens when dragged later', () => {
    expect(trimOverlayStart(span(1_000, 5_000), 3_000)).toEqual(span(3_000, 3_000))
  })

  it('lengthens when dragged earlier', () => {
    expect(trimOverlayStart(span(1_000, 5_000), 0)).toEqual(span(0, 6_000))
  })

  it('stops at the minimum span, not at the end', () => {
    /*
      At the right-hand limit the binding constraint is the minimum duration,
      which is why this cannot be written as "clamp the start to the end".
    */
    const s = trimOverlayStart(span(1_000, 5_000), 999_999)
    expect(s.duration).toBe(MIN_CLIP_MICROS)
    expect(s.start + s.duration).toBe(6_000)
  })

  it('never starts before the project', () => {
    const s = trimOverlayStart(span(1_000, 5_000), -9_000)
    expect(s.start).toBe(0)
    expect(s.start + s.duration).toBe(6_000)
  })
})

describe('trimming the end edge, with the start fixed', () => {
  it('lengthens and shortens', () => {
    expect(trimOverlayEnd(span(1_000, 5_000), 9_000)).toEqual(span(1_000, 8_000))
    expect(trimOverlayEnd(span(1_000, 5_000), 3_000)).toEqual(span(1_000, 2_000))
  })

  it('stops at the minimum span', () => {
    expect(trimOverlayEnd(span(1_000, 5_000), 0).duration).toBe(MIN_CLIP_MICROS)
  })

  it('leaves the start exactly where it was', () => {
    // A trim of one edge must not move the other; that would be a move wearing
    // a trim's name.
    expect(trimOverlayEnd(span(1_000, 5_000), 0).start).toBe(1_000)
  })
})

describe('what a released retime dispatches', () => {
  const anchor = span(1_000, 5_000)

  it('commits a real change', () => {
    expect(commitOverlaySpan({ anchor, draft: span(2_000, 5_000) })).toEqual(span(2_000, 5_000))
  })

  it('dispatches nothing when cancelled', () => {
    expect(commitOverlaySpan({ anchor, draft: span(9_000, 5_000), cancelled: true })).toBeNull()
  })

  it('dispatches nothing when returned to the anchor', () => {
    expect(commitOverlaySpan({ anchor, draft: span(1_000, 5_000) })).toBeNull()
  })

  it('dispatches nothing when held against a clamp already in force', () => {
    /*
      Dragging further left an overlay that already starts at zero produces a
      stream of identical clamped values. Every one is a no-op, and the reducer
      would return the same project for each — but not saying it is a stronger
      guarantee than being ignored.
    */
    const atZero = span(0, 5_000)
    const clamped = moveOverlaySpan(atZero, -100_000)
    expect(commitOverlaySpan({ anchor: atZero, draft: clamped })).toBeNull()
  })

  it('refuses a sub-minimum duration', () => {
    expect(commitOverlaySpan({ anchor, draft: span(1_000, 10) })).toBeNull()
  })

  it('refuses a non-finite span', () => {
    expect(commitOverlaySpan({ anchor, draft: span(NaN, 5_000) })).toBeNull()
  })
})

describe('span equality', () => {
  it('compares both fields', () => {
    expect(sameSpan(span(1, 2), span(1, 2))).toBe(true)
    expect(sameSpan(span(1, 2), span(1, 3))).toBe(false)
    expect(sameSpan(span(1, 2), span(2, 2))).toBe(false)
  })
})

describe('the resolver’s entry/exit rule, at the microsecond', () => {
  /**
   * The bars and the renderer must agree about which instants an overlay
   * occupies, or a caption highlights in the timeline while nothing is on
   * screen. This pins the resolver's own answer at both edges.
   */
  const projectWith = async (start: number, duration: number) => {
    const { createVideoProject } = await import('../src/index')
    const base = createVideoProject({ size: { width: 1080, height: 1920 } })
    return {
      ...base,
      overlays: [
        {
          id: 'a',
          type: 'text',
          start,
          duration,
          transform: { x: 0.5, y: 0.5, scale: 1, rotation: 0 },
          opacity: 1,
          data: { spans: [{ text: 'a' }], align: 'center', maxWidth: 0.8 },
        },
      ],
    } as never
  }

  const drawnAt = async (project: unknown, timeUs: number) => {
    const { resolveVideoScene } = await import('../src/index')
    const scene = resolveVideoScene(project as never, timeUs)
    return scene.commands.some((c) => (c as { op: string }).op === 'overlay')
  }

  it('is inclusive at entry and exclusive at exit', async () => {
    const project = await projectWith(1_000_000, 2_000_000)
    // start − 1, start, start + 1
    expect(await drawnAt(project, 999_999)).toBe(false)
    expect(await drawnAt(project, 1_000_000)).toBe(true)
    expect(await drawnAt(project, 1_000_001)).toBe(true)
    // end − 1, end, end + 1
    expect(await drawnAt(project, 2_999_999)).toBe(true)
    expect(await drawnAt(project, 3_000_000)).toBe(false)
    expect(await drawnAt(project, 3_000_001)).toBe(false)
  })

  it('agrees with `spanContains` at every one of those instants', async () => {
    // One rule, two callers. A bar that highlighted on a different test than
    // the renderer draws on would be wrong for exactly one microsecond, which
    // is the hardest kind of wrong to notice.
    const { spanContains } = await import('../src/overlayLanes')
    const project = await projectWith(1_000_000, 2_000_000)
    const span = { startUs: 1_000_000, endUs: 3_000_000 }
    for (const t of [999_999, 1_000_000, 1_000_001, 2_999_999, 3_000_000, 3_000_001]) {
      expect(spanContains(span, t)).toBe(await drawnAt(project, t))
    }
  })

  it('holds at a one-microsecond-minimum span', async () => {
    const project = await projectWith(5_000, 1_000)
    expect(await drawnAt(project, 4_999)).toBe(false)
    expect(await drawnAt(project, 5_000)).toBe(true)
    expect(await drawnAt(project, 5_999)).toBe(true)
    expect(await drawnAt(project, 6_000)).toBe(false)
  })

  it('draws an overlay starting at zero, at zero', async () => {
    const project = await projectWith(0, 1_000_000)
    expect(await drawnAt(project, 0)).toBe(true)
  })
})
