import {
  createVideoClip,
  createVideoProject,
  layout,
  MICROS_PER_SECOND,
  MIN_CLIP_MICROS,
  type TimelineViewport,
} from '@pictor-sdk/video-core'
import { describe, expect, it } from 'vitest'
import {
  applyAutoscroll,
  clipAtX,
  dragAutoscroll,
  reorderTargetIndex,
  snapEdges,
  timeAtX,
  trimAtX,
} from '../src/interactions'

const S = MICROS_PER_SECOND
const view: TimelineViewport = { pxPerSecond: 100, widthPx: 300, scrollPx: 0 }

const project = createVideoProject({
  clips: [
    createVideoClip('video', 'a', { duration: 4 * S }, { id: 'a' }),
    createVideoClip('video', 'b', { duration: 6 * S }, { id: 'b' }),
    createVideoClip('video', 'c', { duration: 2 * S }, { id: 'c' }),
  ],
})
const placements = layout(project)

describe('snapEdges', () => {
  it('is zero plus every clip boundary', () => {
    expect(snapEdges(placements)).toEqual([0, 0, 4 * S, 4 * S, 10 * S, 10 * S, 12 * S])
  })
})

describe('clipAtX', () => {
  it('finds the clip under a point', () => {
    expect(clipAtX(placements, view, 50)?.clip.id).toBe('a')
    expect(clipAtX(placements, view, 500)?.clip.id).toBe('b')
  })

  it('gives a seam to the clip that starts there', () => {
    expect(clipAtX(placements, view, 400)?.clip.id).toBe('b')
  })

  it('is null past the end', () => {
    expect(clipAtX(placements, view, 5000)).toBeNull()
  })

  it('accounts for scroll', () => {
    expect(clipAtX(placements, { ...view, scrollPx: 400 }, 0)?.clip.id).toBe('b')
  })
})

describe('timeAtX', () => {
  it('maps a viewport x to timeline time, including scroll', () => {
    expect(timeAtX(view, 150)).toBe(1_500_000)
    expect(timeAtX({ ...view, scrollPx: 100 }, 150)).toBe(2_500_000)
  })

  it('never goes negative', () => {
    expect(timeAtX(view, -50)).toBe(0)
  })

  it('clamps to the duration when one is given', () => {
    expect(timeAtX(view, 9999, { durationUs: 12 * S })).toBe(12 * S)
  })

  it('snaps to a nearby edge when asked', () => {
    const edges = snapEdges(placements)
    // 398 px is 3.98 s — just short of the 4 s seam.
    expect(timeAtX(view, 398, { edges, snapThresholdUs: 50_000 })).toBe(4 * S)
  })

  it('does not snap without a threshold', () => {
    const edges = snapEdges(placements)
    expect(timeAtX(view, 398, { edges })).toBe(3_980_000)
  })
})

describe('trimAtX', () => {
  const clip = createVideoClip('video', 'a', { duration: 10 * S }, { id: 'a' })
  const drag = { clipId: 'a', edge: 'left' as const, origin: clip, originStartUs: 0 }

  it('maps a drag to a source time on the left edge', () => {
    expect(trimAtX(drag, view, 300)).toEqual({ sourceIn: 3 * S })
  })

  it('maps a drag on the right edge', () => {
    const right = { ...drag, edge: 'right' as const }
    expect(trimAtX(right, view, 700)).toEqual({ sourceOut: 7 * S })
  })

  it('is measured from the clip as it was, not as it is becoming', () => {
    // Two updates in a drag: the second must depend only on x, so dragging
    // back to where it started returns the original value exactly.
    const first = trimAtX(drag, view, 300)
    const back = trimAtX(drag, view, 0)
    expect(first).toEqual({ sourceIn: 3 * S })
    expect(back).toEqual({ sourceIn: 0 })
  })

  it('respects speed, so a 2x clip trims to the right frame', () => {
    const fast = { ...drag, origin: { ...clip, speed: 2 } }
    // Three seconds along the timeline is six seconds into the source.
    expect(trimAtX(fast, view, 300)).toEqual({ sourceIn: 6 * S })
  })

  it('cannot invert the clip, however far the drag goes', () => {
    const past = trimAtX(drag, view, 99_999)
    expect(past.sourceIn).toBe(10 * S - MIN_CLIP_MICROS)
    const right = trimAtX({ ...drag, edge: 'right' }, view, -99_999)
    expect(right.sourceOut).toBe(MIN_CLIP_MICROS)
  })

  it('is measured from where the clip starts on the timeline', () => {
    const second = {
      clipId: 'b',
      edge: 'left' as const,
      origin: createVideoClip('video', 'b', { duration: 6 * S }, { id: 'b' }),
      originStartUs: 4 * S,
    }
    // 500 px is 5 s on the timeline — one second into a clip that starts at 4.
    expect(trimAtX(second, view, 500)).toEqual({ sourceIn: 1 * S })
  })
})

describe('reorderTargetIndex', () => {
  it('drops before a clip when left of its midpoint', () => {
    // Measured where the clips actually are on screen — the timeline does not
    // reflow under the finger mid-drag. With 'a' dragged, the others sit at
    // b 400..1000 (midpoint 700) and c 1000..1200 (midpoint 1100).
    expect(reorderTargetIndex(placements, view, 'a', 100)).toBe(0)
    expect(reorderTargetIndex(placements, view, 'a', 800)).toBe(1)
  })

  it('drops at the end when dragged past everything', () => {
    expect(reorderTargetIndex(placements, view, 'a', 5000)).toBe(2)
  })

  it('excludes the dragged clip, so it cannot fight its own position', () => {
    // With 'b' dragged the others are 'a' (0..400) and 'c' (1000..1200).
    expect(reorderTargetIndex(placements, view, 'b', 100)).toBe(0)
    expect(reorderTargetIndex(placements, view, 'b', 500)).toBe(1)
  })
})

describe('autoscroll', () => {
  it('is zero away from the edges', () => {
    expect(dragAutoscroll(view, 150)).toBe(0)
  })

  it('pulls both ways near the edges', () => {
    expect(dragAutoscroll(view, 5)).toBeLessThan(0)
    expect(dragAutoscroll(view, 295)).toBeGreaterThan(0)
  })

  it('advances the scroll, bounded by the content', () => {
    expect(applyAutoscroll(view, 600, 0.5, 1200)).toBe(300)
    // Cannot pass the end of the content, less one viewport.
    expect(applyAutoscroll({ ...view, scrollPx: 800 }, 600, 1, 1000)).toBe(700)
    // Cannot go before zero.
    expect(applyAutoscroll(view, -600, 1, 1200)).toBe(0)
  })
})
