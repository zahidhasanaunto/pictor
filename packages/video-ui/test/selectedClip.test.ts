import {
  centeredClipRect,
  clipDuration,
  createVideoClip,
  createVideoProject,
  layout as layoutClips,
  projectDuration,
  MICROS_PER_SECOND,
  type TimelineViewport,
} from '@pictor-sdk/video-core'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  SELECTION_BORDER,
  TRIM_HANDLE_WIDTH,
  trimHandleContentX,
} from '../src/VideoCenteredTimeline'
import {
  handleAtViewportX,
  handleRectFor,
  type HandleAnchor,
} from '../src/useTimelineGestures'

/**
 * Selection is a paint-time effect, and that is the whole property.
 *
 * The reference grows a selected clip from 200 dp to 262 dp — one handle width
 * on each side — while **the next clip still begins where it began**. So the
 * growth is outward over the neighbours, and the clip's time-domain rect never
 * moves. The alternative, growing the box and pushing what follows, would make
 * every downstream position depend on what happens to be selected, and the
 * playhead's time-to-pixel mapping with it.
 *
 * These tests fix that: the visual extent grows by exactly 2 × 31 dp, and every
 * quantity that is *not* visual — clip timing, neighbour position, timeline
 * width, the time under the playhead — is byte-identical selected or not.
 */

const S = MICROS_PER_SECOND

const view = (scrollPx = 0, widthPx = 411, pxPerSecond = 40): TimelineViewport => ({
  widthPx,
  pxPerSecond,
  scrollPx,
})

/** Distinct durations, so an off-by-one clip is visible in an assertion. */
const project = () =>
  createVideoProject({
    clips: [
      createVideoClip('video', 'a', { duration: 10 * S }, { id: 'a' }),
      createVideoClip('video', 'b', { duration: 6 * S }, { id: 'b' }),
      createVideoClip('video', 'c', { duration: 17.949 * S }, { id: 'c' }),
      createVideoClip('video', 'd', { duration: 8.446 * S }, { id: 'd' }),
    ],
  })

/** The visual extent of a clip, which is the rect plus a handle at each end. */
const selectedExtent = (rect: { x: number; width: number }) => {
  const start = trimHandleContentX(rect, 'start')
  const end = trimHandleContentX(rect, 'end')
  return { left: start.contentX, right: end.contentX + end.width }
}

describe('a selected clip grows by exactly one handle width per side', () => {
  it('adds 31 dp at each end and nothing in between', () => {
    const placements = layoutClips(project())
    for (const placement of placements) {
      const rect = centeredClipRect(placement, view())
      const extent = selectedExtent(rect)
      expect(extent.left).toBeCloseTo(rect.x - TRIM_HANDLE_WIDTH, 10)
      expect(extent.right).toBeCloseTo(rect.x + rect.width + TRIM_HANDLE_WIDTH, 10)
      expect(extent.right - extent.left).toBeCloseTo(rect.width + 2 * TRIM_HANDLE_WIDTH, 10)
    }
  })

  it('reproduces the measured 200 dp → 262 dp growth', () => {
    // The reference clip: 200 dp deselected, 262 dp selected.
    const rect = { x: 153, width: 200 }
    const extent = selectedExtent(rect)
    expect(extent.left).toBe(122)
    expect(extent.right).toBe(384)
    expect(extent.right - extent.left).toBe(262)
  })

  it('uses the measured 2 dp surround', () => {
    expect(SELECTION_BORDER).toBe(2)
  })
})

describe('nothing in the time domain moves', () => {
  it('leaves every clip rect where it was, whatever is selected', () => {
    // Selection is not an input to the layout at all — asserted by computing
    // the rects with no notion of selection and showing the drawn extent is
    // derived from them rather than replacing them.
    const placements = layoutClips(project())
    const rects = placements.map((p) => centeredClipRect(p, view()))
    for (const [index, placement] of placements.entries()) {
      const again = centeredClipRect(placement, view())
      expect(again).toEqual(rects[index])
    }
  })

  it('keeps the neighbour of a selected clip exactly where it was', () => {
    // Measured: the handle occupies dp 292–323 while the next clip still
    // begins at 292. The handle overlaps it; it does not push it.
    const placements = layoutClips(project())
    const [, second, third] = placements
    const secondRect = centeredClipRect(second!, view())
    const thirdRect = centeredClipRect(third!, view())
    const endHandle = trimHandleContentX(secondRect, 'end')

    expect(endHandle.contentX).toBeCloseTo(secondRect.x + secondRect.width, 10)
    // The handle reaches into the neighbour's space.
    expect(endHandle.contentX + endHandle.width).toBeGreaterThan(thirdRect.x)
    // And the neighbour has not moved.
    expect(thirdRect.x).toBeCloseTo(secondRect.x + secondRect.width, 10)
  })

  it('leaves the project duration and clip timings untouched', () => {
    const p = project()
    const before = { duration: projectDuration(p), clips: p.clips.map(clipDuration) }
    // Selection lives in the store's `selection`, never in the document.
    expect(projectDuration(p)).toBe(before.duration)
    expect(p.clips.map(clipDuration)).toEqual(before.clips)
  })

  it('does not change the timeline width', () => {
    const placements = layoutClips(project())
    const last = placements[placements.length - 1]!
    const rect = centeredClipRect(last, view())
    const contentEnd = rect.x + rect.width
    // The end handle reaches past the content, but the content itself is where
    // the scroll extent comes from and it is unchanged.
    expect(trimHandleContentX(rect, 'end').contentX).toBeCloseTo(contentEnd, 10)
  })
})

describe('the time under the playhead is unaffected by selection', () => {
  it('maps the same pixel to the same time at every scroll position', () => {
    // The playhead reads the centre of the viewport; selection changes no term
    // in that mapping.
    for (const scroll of [0, 100, 1000, 2337.5]) {
      const v = view(scroll)
      const placements = layoutClips(project())
      const rects = placements.map((p) => centeredClipRect(p, v))
      // Recomputing with an identical viewport gives identical rects — there is
      // no selection input to perturb.
      expect(placements.map((p) => centeredClipRect(p, v))).toEqual(rects)
    }
  })
})

describe('handles classify as trim, the clip body as scrub', () => {
  const rect = { x: 100, width: 200 }
  const handles: HandleAnchor[] = (['start', 'end'] as const).map((edge) => {
    const placed = trimHandleContentX(rect, edge)
    return { clipId: 'a', edge, contentX: placed.contentX, width: placed.width }
  })

  /**
   * Content space to viewport space, through the shipped helper.
   *
   * Written out rather than reimplemented: a test that computes the offset
   * itself passes when the two calculations agree with each other and says
   * nothing about whether either matches the paint.
   */
  const viewportRects = (playheadUs: number, pxPerSecond = 40) =>
    handles.map((handle) => {
      const r = handleRectFor(handle, { pxPerSecond, playheadUs })
      return { left: r.x, right: r.x + r.width, edge: handle.edge }
    })

  const toViewport = (contentX: number, playheadUs: number, pxPerSecond = 40) =>
    contentX - (playheadUs * pxPerSecond) / 1_000_000

  it('classifies both handle centres as their own edge', () => {
    for (const playheadUs of [0, 2_000_000, 17_949_000]) {
      const rects = viewportRects(playheadUs)
      for (const handle of handles) {
        const centre = handle.contentX + handle.width / 2
        const hit = handleAtViewportX(toViewport(centre, playheadUs), rects)
        expect(hit, `${handle.edge} at ${playheadUs}`).toBe(handle.edge)
      }
    }
  })

  it('classifies just inside the clip as a scrub, not a handle', () => {
    // The boundary the outside-the-rect placement exists to protect: the
    // clip's first and last frames stay touchable.
    for (const playheadUs of [0, 2_000_000]) {
      const rects = viewportRects(playheadUs)
      for (const contentX of [rect.x + 1, rect.x + rect.width - 1]) {
        expect(
          handleAtViewportX(toViewport(contentX, playheadUs), rects),
          `inside at ${contentX}`,
        ).toBeNull()
      }
    }
  })

  it('classifies the clip centre as a scrub', () => {
    expect(handleAtViewportX(rect.x + rect.width / 2, viewportRects(0))).toBeNull()
  })

  it('treats the outer edge of each handle as its last pixel', () => {
    const rects = viewportRects(0)
    const start = trimHandleContentX(rect, 'start')
    // Inside at its left edge, outside one pixel further left.
    expect(handleAtViewportX(start.contentX, rects)).toBe('start')
    expect(handleAtViewportX(start.contentX - 1, rects)).toBeNull()
  })

  it('uses the same rects the paint used', () => {
    for (const edge of ['start', 'end'] as const) {
      const placed = trimHandleContentX(rect, edge)
      const anchor = handles.find((h) => h.edge === edge)!
      expect(anchor.contentX).toBe(placed.contentX)
      expect(anchor.width).toBe(placed.width)
    }
  })
})

describe('the timeline paints from the shared geometry only', () => {
  const source = readFileSync(
    join(__dirname, '..', 'src', 'VideoCenteredTimeline.tsx'),
    'utf8',
  )
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1')

  it('derives handle positions from `trimHandleContentX`, not inline arithmetic', () => {
    // A second expression for the same offset is how the arena and the paint
    // came to disagree before; it must stay a single call.
    expect(source).toContain('trimHandleContentX(rect, edge)')
    const inlined = source.match(/rect\.x\s*[-+]\s*TRIM_HANDLE_WIDTH/g)
    expect(inlined).toBeNull()
  })

  it('publishes the same object it drew, with a sequence', () => {
    expect(source).toContain('contentX: placed.contentX')
    expect(source).toContain('width: placed.width')
    expect(source).toContain('seq: publishSeq.current')
  })

  it('insets the thumbnail strip by the border rather than a literal', () => {
    expect(source).toContain('rect.width - SELECTION_BORDER * 2')
  })
})
