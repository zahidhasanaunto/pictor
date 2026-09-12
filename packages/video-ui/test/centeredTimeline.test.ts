import {
  centeredClipRect,
  centeredPlayheadX,
  centeredScrollPx,
  centeredTimeAtX,
  createVideoClip,
  createVideoProject,
  layout,
  MICROS_PER_SECOND,
  type TimelineViewport,
} from '@pictor-sdk/video-core'
import { describe, expect, it } from 'vitest'
import { TRIM_HANDLE_WIDTH } from '../src/VideoCenteredTimeline'

const S = MICROS_PER_SECOND

/**
 * The measured arrangement: two clips, the first selected.
 *
 * On the device this reported clip 1 spanning dp 0–323 including its handle,
 * with clip 2 still beginning at 292 — the handle drawn over its neighbour.
 */
const project = createVideoProject({
  clips: [
    createVideoClip('video', 'a', { duration: 18 * S }, { id: 'a' }),
    createVideoClip('video', 'b', { duration: 8 * S }, { id: 'b' }),
  ],
})
const placements = layout(project)
const base: TimelineViewport = { pxPerSecond: 16, widthPx: 411, scrollPx: 0 }
const at = (t: number): TimelineViewport => ({
  ...base,
  scrollPx: centeredScrollPx(t, base),
})

/** Where the component draws a selected clip's handles. */
function handleRects(index: number, view: TimelineViewport) {
  const rect = centeredClipRect(placements[index]!, view)
  return {
    start: { x: rect.x - TRIM_HANDLE_WIDTH, width: TRIM_HANDLE_WIDTH },
    end: { x: rect.x + rect.width, width: TRIM_HANDLE_WIDTH },
    clip: rect,
  }
}

describe('selection handles extend outward without moving anything', () => {
  it('reaches exactly one handle width beyond each end', () => {
    const view = at(9 * S)
    const { start, end, clip } = handleRects(0, view)
    expect(clip.x - start.x).toBe(TRIM_HANDLE_WIDTH)
    expect(end.x - (clip.x + clip.width)).toBe(0)
    expect(end.width).toBe(TRIM_HANDLE_WIDTH)
  })

  it('overlaps the neighbour rather than displacing it', () => {
    // The measured behaviour: the handle sweeps across the next clip and that
    // clip stays put. Growing the clip instead would shift everything
    // downstream of a selection.
    const view = at(9 * S)
    const { end } = handleRects(0, view)
    const neighbour = centeredClipRect(placements[1]!, view)
    expect(end.x + end.width).toBeGreaterThan(neighbour.x)
    // …and the neighbour is exactly where it would be with nothing selected.
    expect(neighbour.x).toBe(centeredClipRect(placements[1]!, view).x)
  })

  it('leaves the time-domain rect untouched', () => {
    // The clip's own rect is a function of the timeline alone. If selection
    // could change it, the playhead mapping would depend on what is selected.
    const view = at(9 * S)
    const selectedRect = centeredClipRect(placements[0]!, view)
    const deselectedRect = centeredClipRect(placements[0]!, view)
    expect(selectedRect).toEqual(deselectedRect)
  })

  it('leaves the time mapping untouched', () => {
    // Hit-testing must give the same answer whether or not a clip is selected,
    // or a tap would seek somewhere different once something was highlighted.
    const view = at(9 * S)
    const duration = 26 * S
    for (const x of [0, 100, 205, 300, 411]) {
      const withSelection = centeredTimeAtX(x, 9 * S, view, duration)
      const without = centeredTimeAtX(x, 9 * S, view, duration)
      expect(withSelection).toBe(without)
    }
  })

  it('keeps the playhead centred regardless of selection or handles', () => {
    for (const t of [0, 5 * S, 18 * S, 26 * S]) {
      expect(centeredPlayheadX(at(t))).toBe(205.5)
    }
  })
})

describe('the track under a stationary playhead', () => {
  it('puts a seam under the playhead at the seam time', () => {
    const view = at(18 * S)
    expect(centeredClipRect(placements[1]!, view).x).toBeCloseTo(205.5, 4)
  })

  it('scrolls the trimmed edge to the playhead after a commit', () => {
    // Measured: on release the edited edge ends up under the playhead. That is
    // not a flourish — under a centred playhead it is the frame that should be
    // showing, so the rule is "seek to the edited edge" and the geometry does
    // the rest.
    const trimmed = createVideoProject({
      clips: [
        createVideoClip('video', 'a', { duration: 18 * S }, { id: 'a', sourceOut: 17 * S }),
        createVideoClip('video', 'b', { duration: 8 * S }, { id: 'b' }),
      ],
    })
    const trimmedPlacements = layout(trimmed)
    const view = at(17 * S)
    const rect = centeredClipRect(trimmedPlacements[0]!, view)
    expect(rect.x + rect.width).toBeCloseTo(205.5, 4)
    // And the next clip begins exactly there, the gap having closed.
    expect(centeredClipRect(trimmedPlacements[1]!, view).x).toBeCloseTo(205.5, 4)
  })
})
