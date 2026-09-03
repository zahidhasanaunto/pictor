import { describe, expect, it } from 'vitest'
import {
  autoscrollVelocity,
  snapRasterBounds,
  centeredClipRect,
  centeredContentWidthPx,
  centeredPlayheadX,
  centeredScrollPx,
  centeredTimeAtX,
  clampZoom,
  clipRect,
  panToTime,
  playheadX,
  pxToUs,
  snapTime,
  trimHandleRects,
  trimTo,
  usToPx,
  visibleRange,
  zoomAbout,
  type TimelineViewport,
} from '../src/geometry'
import { createVideoClip, createVideoProject } from '../src/project'
import { MICROS_PER_SECOND } from '../src/time'
import { MIN_CLIP_MICROS, layout } from '../src/timeline'

const S = MICROS_PER_SECOND

/** 100 px per second, 300 px wide, scrolled to 2 s. */
const view: TimelineViewport = { pxPerSecond: 100, widthPx: 300, scrollPx: 200 }

describe('microseconds and pixels', () => {
  it('convert both ways', () => {
    expect(usToPx(1 * S, view)).toBe(100)
    expect(pxToUs(100, view)).toBe(1 * S)
  })

  it('round-trip exactly at every whole pixel', () => {
    for (let px = 0; px <= 500; px++) {
      expect(usToPx(pxToUs(px, view), view)).toBe(px)
    }
  })

  it('scale with zoom', () => {
    const zoomed = { ...view, pxPerSecond: 400 }
    expect(usToPx(1 * S, zoomed)).toBe(400)
    expect(pxToUs(400, zoomed)).toBe(1 * S)
  })
})

describe('visibleRange', () => {
  it('is the span the viewport shows, in timeline time', () => {
    expect(visibleRange(view)).toEqual({ fromUs: 2 * S, toUs: 5 * S })
  })

  it('never starts before zero', () => {
    expect(visibleRange({ ...view, scrollPx: -50 }).fromUs).toBe(0)
  })

  it('can be padded, to fetch slightly ahead of the edge', () => {
    expect(visibleRange(view, 1 * S)).toEqual({ fromUs: 1 * S, toUs: 6 * S })
  })
})

describe('clipRect', () => {
  const project = createVideoProject({
    clips: [
      createVideoClip('video', 'a', { duration: 4 * S }, { id: 'a' }),
      createVideoClip('video', 'b', { duration: 6 * S }, { id: 'b' }),
    ],
  })
  const placements = layout(project)

  it('places a clip at its timeline position, less the scroll', () => {
    expect(clipRect(placements[0]!, view)).toEqual({ x: -200, width: 400 })
    expect(clipRect(placements[1]!, view)).toEqual({ x: 200, width: 600 })
  })

  it('gives a speeded clip its timeline width, not its source width', () => {
    const fast = createVideoProject({
      clips: [createVideoClip('video', 'a', { duration: 10 * S }, { id: 'a', speed: 2 })],
    })
    expect(clipRect(layout(fast)[0]!, view).width).toBe(500)
  })
})

describe('trimHandleRects', () => {
  const project = createVideoProject({
    clips: [createVideoClip('video', 'a', { duration: 4 * S }, { id: 'a' })],
  })
  const placement = layout(project)[0]!

  it('sits the handles inside each end of the clip', () => {
    const { left, right } = trimHandleRects(placement, { ...view, scrollPx: 0 }, 20)
    expect(left).toEqual({ x: 0, width: 20 })
    expect(right).toEqual({ x: 380, width: 20 })
  })

  it('never overlaps them, however narrow the clip', () => {
    const tiny = createVideoProject({
      clips: [createVideoClip('video', 'a', { duration: 100_000 }, { id: 'a' })],
    })
    const { left, right } = trimHandleRects(layout(tiny)[0]!, { ...view, scrollPx: 0 }, 20)
    expect(left.x + left.width).toBeLessThanOrEqual(right.x)
  })
})

describe('playheadX', () => {
  it('is the playhead position in viewport pixels', () => {
    expect(playheadX(2 * S, view)).toBe(0)
    expect(playheadX(3 * S, view)).toBe(100)
  })
})

describe('snapTime', () => {
  const edges = [0, 4 * S, 10 * S]

  it('snaps to a nearby edge', () => {
    expect(snapTime(4 * S + 20_000, edges, 50_000)).toBe(4 * S)
  })

  it('leaves a time that is not near one alone', () => {
    expect(snapTime(7 * S, edges, 50_000)).toBe(7 * S)
  })

  it('prefers the nearest edge when two are in range', () => {
    expect(snapTime(30_000, [0, 50_000], 50_000)).toBe(50_000)
  })

  it('does nothing with a zero threshold, so snapping can be turned off', () => {
    expect(snapTime(4 * S + 1, edges, 0)).toBe(4 * S + 1)
  })
})

describe('trimTo', () => {
  const clip = createVideoClip('video', 'a', { duration: 10 * S }, { id: 'a' })

  it('moves the left edge without passing the right', () => {
    expect(trimTo(clip, 'left', 3 * S)).toEqual({ sourceIn: 3 * S })
    // Stops MIN_CLIP_MICROS short of sourceOut rather than crossing it.
    expect(trimTo(clip, 'left', 11 * S)).toEqual({ sourceIn: 10 * S - MIN_CLIP_MICROS })
  })

  it('moves the right edge without passing the left', () => {
    expect(trimTo(clip, 'right', 7 * S)).toEqual({ sourceOut: 7 * S })
    expect(trimTo(clip, 'right', -1)).toEqual({ sourceOut: MIN_CLIP_MICROS })
  })

  it('never leaves the source', () => {
    expect(trimTo(clip, 'left', -5 * S)).toEqual({ sourceIn: 0 })
    const capped = trimTo(clip, 'right', 99 * S)
    expect(capped.sourceOut).toBe(10 * S)
  })

  it('has no source bound to respect when the duration is unknown', () => {
    const unknown = createVideoClip('video', 'a', {}, { id: 'a', sourceOut: 5 * S })
    expect(trimTo(unknown, 'right', 99 * S).sourceOut).toBe(99 * S)
  })
})

describe('zoom', () => {
  it('clamps to a usable range', () => {
    expect(clampZoom(0.0001)).toBeGreaterThan(0)
    expect(clampZoom(100_000)).toBeLessThan(100_000)
  })

  it('keeps the pinch focus fixed while the scale changes', () => {
    const next = zoomAbout(view, 2, 150)
    // The time under the focal point before and after must be the same.
    const before = pxToUs(150 + view.scrollPx, view)
    const after = pxToUs(150 + next.scrollPx, next)
    expect(Math.abs(after - before)).toBeLessThanOrEqual(1)
  })

  it('never scrolls to a negative offset', () => {
    expect(zoomAbout({ ...view, scrollPx: 0 }, 0.25, 0).scrollPx).toBe(0)
  })
})

describe('autoscrollVelocity', () => {
  it('is zero in the middle of the viewport', () => {
    expect(autoscrollVelocity(150, view, 40)).toBe(0)
  })

  it('pulls left near the left edge and right near the right', () => {
    expect(autoscrollVelocity(10, view, 40)).toBeLessThan(0)
    expect(autoscrollVelocity(295, view, 40)).toBeGreaterThan(0)
  })

  it('grows towards the edge, so the closer you drag the faster it scrolls', () => {
    const near = Math.abs(autoscrollVelocity(2, view, 40))
    const far = Math.abs(autoscrollVelocity(35, view, 40))
    expect(near).toBeGreaterThan(far)
  })

  it('is bounded, so a drag past the edge cannot fling the timeline', () => {
    expect(Math.abs(autoscrollVelocity(-500, view, 40))).toBeLessThanOrEqual(
      Math.abs(autoscrollVelocity(0, view, 40)),
    )
  })
})

describe('the centred-playhead model', () => {
  // 300 dp wide viewport at 100 px per second: the centre sits at 150.
  const view: TimelineViewport = { pxPerSecond: 100, widthPx: 300, scrollPx: 0 }
  const project = createVideoProject({
    clips: [
      createVideoClip('video', 'a', { duration: 4 * S }, { id: 'a' }),
      createVideoClip('video', 'b', { duration: 6 * S }, { id: 'b' }),
    ],
  })
  const placements = layout(project)
  const DURATION = 10 * S

  /** The viewport as it is while the playhead sits at `t`. */
  const at = (t: number): TimelineViewport => ({ ...view, scrollPx: centeredScrollPx(t, view) })

  it('keeps the playhead at the centre whatever the time', () => {
    // The reason the model exists: this number never changes.
    for (const t of [0, 1 * S, 5 * S, DURATION]) {
      expect(centeredPlayheadX(at(t))).toBe(150)
    }
  })

  it('derives scroll from the playhead rather than tracking it separately', () => {
    // Two values that must agree can disagree. One cannot.
    expect(centeredScrollPx(0, view)).toBe(0)
    expect(centeredScrollPx(1 * S, view)).toBe(100)
    expect(centeredScrollPx(DURATION, view)).toBe(1000)
  })

  it('pads by half a viewport at each end so the ends can reach the centre', () => {
    // Without the padding the first frame could never sit under the playhead.
    expect(centeredContentWidthPx(DURATION, view)).toBe(1000 + 300)
  })

  it('puts the first frame under the playhead at time zero', () => {
    const rect = centeredClipRect(placements[0]!, at(0))
    expect(rect.x).toBe(150)
  })

  it('puts the last frame under the playhead at the end', () => {
    // The final instant of the last clip must land exactly on the centre.
    const last = placements[placements.length - 1]!
    const rect = centeredClipRect(last, at(DURATION))
    expect(rect.x + rect.width).toBe(150)
  })

  it('moves a seam under the playhead at the seam time', () => {
    expect(centeredClipRect(placements[1]!, at(4 * S)).x).toBe(150)
  })

  describe('pan maps to time with the opposite sign', () => {
    it('dragging the track right goes backwards', () => {
      // The track follows the finger, so earlier content arrives at the centre.
      expect(panToTime(5 * S, 100, view, DURATION)).toBe(4 * S)
    })

    it('dragging left goes forwards', () => {
      expect(panToTime(5 * S, -100, view, DURATION)).toBe(6 * S)
    })

    it('clamps at both ends instead of scrolling into the padding', () => {
      expect(panToTime(1 * S, 9999, view, DURATION)).toBe(0)
      expect(panToTime(9 * S, -9999, view, DURATION)).toBe(DURATION)
    })

    it('round-trips: panning out and back returns the same time', () => {
      const there = panToTime(5 * S, 137, view, DURATION)
      expect(panToTime(there, -137, view, DURATION)).toBe(5 * S)
    })
  })

  describe('centeredTimeAtX', () => {
    it('reads the playhead time at the centre', () => {
      expect(centeredTimeAtX(150, 5 * S, view, DURATION)).toBe(5 * S)
    })

    it('reads earlier to the left and later to the right', () => {
      expect(centeredTimeAtX(50, 5 * S, view, DURATION)).toBe(4 * S)
      expect(centeredTimeAtX(250, 5 * S, view, DURATION)).toBe(6 * S)
    })

    it('clamps to the timeline', () => {
      expect(centeredTimeAtX(-9999, 5 * S, view, DURATION)).toBe(0)
      expect(centeredTimeAtX(9999, 5 * S, view, DURATION)).toBe(DURATION)
    })

    it('agrees with the clip rects it is hit-testing against', () => {
      // A tap that lands on clip b must report a time inside clip b, or a tap
      // selects one clip and seeks into another.
      const viewport = at(5 * S)
      const rect = centeredClipRect(placements[1]!, viewport)
      const middle = rect.x + rect.width / 2
      const time = centeredTimeAtX(middle, 5 * S, viewport, DURATION)
      expect(time).toBeGreaterThanOrEqual(placements[1]!.start)
      expect(time).toBeLessThanOrEqual(placements[1]!.end)
    })
  })
})

describe('snapping bounds outward', () => {
  it('never clips, and records the offset it introduced', () => {
    const snapped = snapRasterBounds({ x: -0.3, y: 0.2, width: 10.1, height: 5.4 }, 2)
    // Outward on all four sides: floor the origin, ceil the far edge.
    expect(snapped.x).toBe(-0.5)
    expect(snapped.y).toBe(0)
    expect(snapped.x + snapped.width).toBeCloseTo(10, 9)
    expect(snapped.y + snapped.height).toBeCloseTo(6, 9)
  })

  it('produces bounds whose pixel size is a whole number at that scale', () => {
    for (const scale of [1, 1.5, 2, 3]) {
      const snapped = snapRasterBounds({ x: -1.37, y: 2.11, width: 33.9, height: 7.2 }, scale)
      expect(Number.isInteger(Math.round(snapped.width * scale))).toBe(true)
      expect(Math.abs(snapped.width * scale - Math.round(snapped.width * scale))).toBeLessThan(1e-9)
      expect(Math.abs(snapped.height * scale - Math.round(snapped.height * scale))).toBeLessThan(1e-9)
    }
  })

  it('contains the rectangle it was given', () => {
    const visual = { x: -0.3, y: 0.2, width: 10.1, height: 5.4 }
    const snapped = snapRasterBounds(visual, 2)
    expect(snapped.x).toBeLessThanOrEqual(visual.x)
    expect(snapped.y).toBeLessThanOrEqual(visual.y)
    expect(snapped.x + snapped.width).toBeGreaterThanOrEqual(visual.x + visual.width)
    expect(snapped.y + snapped.height).toBeGreaterThanOrEqual(visual.y + visual.height)
  })
})
