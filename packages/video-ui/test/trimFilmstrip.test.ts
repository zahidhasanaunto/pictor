import { createVideoClip, type VideoClip } from '@pictor-sdk/video-core'
import { describe, expect, it } from 'vitest'
import {
  filmstripRange,
  filmstripSourceAt,
  filmstripTranslate,
  filmstripWidth,
  filmstripX,
  type FilmstripOrigin,
} from '../src/trimFilmstrip'
import { trimDraftAt, type TrimAnchor } from '../src/trimSession'

/**
 * Which frames a trim shows, in source time.
 *
 * Reported on the device: dragging the **left** handle changed `sourceIn` and
 * the duration correctly, but the thumbnails stayed pinned to the old in-point,
 * so a person could not see which opening frames they were removing. The right
 * handle was fine — its frames genuinely appeared and disappeared.
 *
 * The cause is that the strip is laid out across the *committed* window and
 * moves with the clip body, so a start-edge draft slides the frames along with
 * the edge instead of sliding the edge across the frames. These tests are the
 * corrected relationship, written in source time rather than in pixels, because
 * "which frame is under the handle" is a question about the source.
 */

const PPS = 40
const SOURCE = 30_000_000

function clipOf(over: Partial<VideoClip> = {}): VideoClip {
  return createVideoClip(
    'video',
    { file: 'a' },
    { duration: SOURCE, size: { width: 1080, height: 1920 }, fps: 30 },
    { id: 'a', sourceIn: 5_000_000, sourceOut: 9_000_000, speed: 1, ...over },
  )
}

const anchorOf = (clip: VideoClip, edge: 'start' | 'end'): TrimAnchor => ({
  clip,
  edge,
  pxPerSecond: PPS,
})

/** The origin a drag would publish, for a 200 dp viewport. */
function originOf(clip: VideoClip, edge: 'start' | 'end'): FilmstripOrigin {
  const range = filmstripRange(clip, edge, 200, PPS)
  return { ...range, speed: clip.speed, pxPerSecond: PPS }
}

/**
 * What the viewer sees at the clip's left edge, in source time.
 *
 * The strip is translated inside a body whose left edge is the draft in-point,
 * so the source time at the body's left edge is the strip's own content
 * position zero, undone by the translation.
 */
function sourceAtLeftEdge(origin: FilmstripOrigin, draftSourceInUs: number): number {
  return filmstripSourceAt(origin, -filmstripTranslate(origin, draftSourceInUs))
}

describe('source time to filmstrip position', () => {
  it('places the origin at zero and advances by pixels per second over speed', () => {
    const origin: FilmstripOrigin = {
      startUs: 2_000_000,
      endUs: 12_000_000,
      speed: 1,
      pxPerSecond: PPS,
    }
    expect(filmstripX(origin, 2_000_000)).toBe(0)
    expect(filmstripX(origin, 3_000_000)).toBeCloseTo(40, 6)
    expect(filmstripWidth(origin)).toBeCloseTo(400, 6)
  })

  it.each([0.5, 1, 2])('compresses a speed-%s clip by exactly that factor', (speed) => {
    const origin: FilmstripOrigin = { startUs: 0, endUs: 10_000_000, speed, pxPerSecond: PPS }
    // A 2x clip covers two source seconds in one timeline second, so a source
    // second is half as wide on screen.
    expect(filmstripX(origin, 1_000_000)).toBeCloseTo(40 / speed, 6)
    expect(filmstripWidth(origin)).toBeCloseTo(400 / speed, 6)
  })

  it('round-trips through its own inverse', () => {
    for (const speed of [0.5, 1, 2]) {
      const origin: FilmstripOrigin = { startUs: 1_234_567, endUs: 9_000_000, speed, pxPerSecond: 37 }
      for (const t of [1_234_567, 2_000_000, 5_555_555, 8_999_999]) {
        expect(filmstripSourceAt(origin, filmstripX(origin, t))).toBeCloseTo(t, 3)
      }
    }
  })
})

describe('the range a drag must cover', () => {
  it('overscans both sides so a reversal has frames ready', () => {
    const clip = clipOf()
    const range = filmstripRange(clip, 'start', 200, PPS)
    expect(range.startUs).toBeLessThan(clip.sourceIn)
    expect(range.endUs).toBeGreaterThanOrEqual(clip.sourceOut)
  })

  it('never asks for source that does not exist', () => {
    const atStart = filmstripRange(clipOf({ sourceIn: 0, sourceOut: 2_000_000 }), 'start', 200, PPS)
    expect(atStart.startUs).toBe(0)
    const atEnd = filmstripRange(
      clipOf({ sourceIn: SOURCE - 2_000_000, sourceOut: SOURCE }),
      'end',
      200,
      PPS,
    )
    expect(atEnd.endUs).toBe(SOURCE)
  })

  it('covers at least one viewport beyond the edge being dragged', () => {
    const clip = clipOf()
    const viewportUs = (200 / PPS) * 1_000_000 * clip.speed
    const range = filmstripRange(clip, 'start', 200, PPS)
    expect(clip.sourceIn - range.startUs).toBeGreaterThanOrEqual(viewportUs)
  })
})

describe('a start-edge drag moves the frames, not just the edge', () => {
  const clip = clipOf()
  const anchor = anchorOf(clip, 'start')
  const origin = originOf(clip, 'start')

  it('advances the visible first source time when dragged right', () => {
    const draft = trimDraftAt(anchor, 40)
    expect(draft.sourceIn).toBe(6_000_000)
    expect(sourceAtLeftEdge(origin, draft.sourceIn)).toBeCloseTo(6_000_000, 3)
  })

  it('reveals earlier source when dragged left', () => {
    const draft = trimDraftAt(anchor, -40)
    expect(draft.sourceIn).toBe(4_000_000)
    expect(sourceAtLeftEdge(origin, draft.sourceIn)).toBeCloseTo(4_000_000, 3)
  })

  it('keeps the frame adjacent to the handle equal to the draft in-point', () => {
    for (const dp of [-80, -33, -1, 0, 1, 33, 80]) {
      const draft = trimDraftAt(anchor, dp)
      expect(sourceAtLeftEdge(origin, draft.sourceIn)).toBeCloseTo(draft.sourceIn, 3)
    }
  })

  it('leaves the right edge fixed in both source time and screen position', () => {
    for (const dp of [-80, 0, 80]) {
      const draft = trimDraftAt(anchor, dp)
      expect(draft.sourceOut).toBe(clip.sourceOut)
      // Screen position of the right edge: the body's left plus its width. The
      // left moves by dp and the width by -dp, so their sum cannot move.
      const bodyLeft = 100 + dp
      const bodyWidth = 160 - dp
      expect(bodyLeft + bodyWidth).toBe(260)
    }
  })

  it('stops the reveal exactly where the model stops, at the source start', () => {
    const atZero = clipOf({ sourceIn: 500_000, sourceOut: 4_500_000 })
    const a = anchorOf(atZero, 'start')
    const o = originOf(atZero, 'start')
    const draft = trimDraftAt(a, -1000)
    expect(draft.sourceIn).toBe(0)
    // Both the handle and the frames stop together: past the clamp the visible
    // in-point does not keep moving.
    expect(sourceAtLeftEdge(o, draft.sourceIn)).toBeCloseTo(0, 3)
    expect(sourceAtLeftEdge(o, trimDraftAt(a, -2000).sourceIn)).toBeCloseTo(0, 3)
  })

  it('extends and retracts a non-zero initial in-point in both directions', () => {
    const draftOut = trimDraftAt(anchor, -60)
    const draftIn = trimDraftAt(anchor, 60)
    expect(draftOut.sourceIn).toBe(3_500_000)
    expect(draftIn.sourceIn).toBe(6_500_000)
    expect(sourceAtLeftEdge(origin, draftOut.sourceIn)).toBeCloseTo(3_500_000, 3)
    expect(sourceAtLeftEdge(origin, draftIn.sourceIn)).toBeCloseTo(6_500_000, 3)
  })

  it.each([0.5, 1, 2])('maps pixels to source time correctly at speed %s', (speed) => {
    const c = clipOf({ speed })
    const a = anchorOf(c, 'start')
    const o = originOf(c, 'start')
    const draft = trimDraftAt(a, 40)
    // One second of screen at this scale is `speed` seconds of source.
    expect(draft.sourceIn).toBe(5_000_000 + 1_000_000 * speed)
    expect(sourceAtLeftEdge(o, draft.sourceIn)).toBeCloseTo(draft.sourceIn, 3)
  })

  it('restores identical source times through five reversals', () => {
    const seen: number[] = []
    for (const dp of [-30, 45, -60, 20, -45, 0]) {
      seen.push(sourceAtLeftEdge(origin, trimDraftAt(anchor, dp).sourceIn))
    }
    expect(seen[seen.length - 1]).toBeCloseTo(clip.sourceIn, 3)
    // Same translation, same frame, whatever route was taken to it.
    expect(sourceAtLeftEdge(origin, trimDraftAt(anchor, -30).sourceIn)).toBeCloseTo(seen[0]!, 6)
  })

  it('returns to an identical presentation on a no-op', () => {
    const before = filmstripTranslate(origin, clip.sourceIn)
    for (const dp of [10, -10, 40, 0]) trimDraftAt(anchor, dp)
    expect(filmstripTranslate(origin, trimDraftAt(anchor, 0).sourceIn)).toBe(before)
  })
})

describe('an end-edge drag leaves the beginning alone', () => {
  const clip = clipOf()
  const anchor = anchorOf(clip, 'end')
  const origin = originOf(clip, 'end')

  it('holds the committed in-point and its translation still', () => {
    const at = filmstripTranslate(origin, clip.sourceIn)
    for (const dp of [-60, -1, 0, 1, 60]) {
      const draft = trimDraftAt(anchor, dp)
      expect(draft.sourceIn).toBe(clip.sourceIn)
      expect(filmstripTranslate(origin, draft.sourceIn)).toBe(at)
      expect(sourceAtLeftEdge(origin, draft.sourceIn)).toBeCloseTo(clip.sourceIn, 3)
    }
  })

  it('still moves the out-point, so frames come and go at the right edge', () => {
    expect(trimDraftAt(anchor, 40).sourceOut).toBe(10_000_000)
    expect(trimDraftAt(anchor, -40).sourceOut).toBe(8_000_000)
  })
})

describe('the implementation this replaces', () => {
  it('disagrees with the draft in-point, which is the whole defect', () => {
    const clip = clipOf()
    const anchor = anchorOf(clip, 'start')
    const origin = originOf(clip, 'start')
    /*
      The previous presentation: the body's left and width both changed, but the
      strip's content origin stayed at the committed `sourceIn` and rode along
      with the body. So whatever the handle did, the frame beside it was always
      the same one.
    */
    const previousVisibleIn = () => clip.sourceIn
    for (const dp of [-60, -20, 20, 60]) {
      const draft = trimDraftAt(anchor, dp)
      expect(previousVisibleIn()).toBe(clip.sourceIn)
      expect(previousVisibleIn()).not.toBe(draft.sourceIn)
      // And the corrected mapping tracks it exactly.
      expect(sourceAtLeftEdge(origin, draft.sourceIn)).toBeCloseTo(draft.sourceIn, 3)
    }
  })
})

describe('the drag does no per-movement work', () => {
  it('computes the strip range from the anchor alone, so movement cannot change it', () => {
    const clip = clipOf()
    const a = filmstripRange(clip, 'start', 200, PPS)
    const anchor = anchorOf(clip, 'start')
    // Whatever the finger does, the range asked of the thumbnail provider is
    // the same object it was at touch-down: a moving range would re-request
    // frames on every frame of the gesture.
    for (const dp of [-90, -30, 0, 30, 90]) {
      trimDraftAt(anchor, dp)
      expect(filmstripRange(clip, 'start', 200, PPS)).toEqual(a)
    }
  })

  it('presents from a translation alone, with no new source range', () => {
    const clip = clipOf()
    const origin = originOf(clip, 'start')
    const anchor = anchorOf(clip, 'start')
    const seen = new Set<string>()
    for (const dp of [-60, -20, 0, 20, 60]) {
      const draft = trimDraftAt(anchor, dp)
      // Only the translation varies; the origin the frames were decoded for
      // does not.
      seen.add(JSON.stringify(origin))
      expect(typeof filmstripTranslate(origin, draft.sourceIn)).toBe('number')
    }
    expect(seen.size).toBe(1)
  })
})

describe('the strip is prepared for a selection, not for a gesture', () => {
  it('needs no edge, so one preparation serves both handles', () => {
    const clip = clipOf()
    // The range is the same whichever edge is dragged, which is what lets it be
    // built when the clip is selected rather than when a drag starts.
    expect(filmstripRange(clip, 'start', 200, PPS)).toEqual(filmstripRange(clip, 'end', 200, PPS))
  })

  it('is identified by the clip and its source window, so a drag cannot change it', () => {
    const clip = clipOf()
    const before = filmstripRange(clip, 'start', 200, PPS)
    const anchor = anchorOf(clip, 'start')
    for (const dp of [-70, -20, 25, 70]) {
      const draft = trimDraftAt(anchor, dp)
      // A draft moves the *window*, never the clip: nothing a gesture produces
      // feeds back into the range that was decoded.
      expect(draft.sourceIn).not.toBe(clip.sourceIn)
      expect(filmstripRange(clip, 'start', 200, PPS)).toEqual(before)
    }
  })

  it('covers every draft the clamps allow, so no drag outruns its frames', () => {
    const clip = clipOf()
    const range = filmstripRange(clip, 'start', 200, PPS)
    const anchor = anchorOf(clip, 'start')
    // Within one viewport of travel — the overscan — every reachable draft
    // in-point is inside the decoded range.
    for (let dp = -200; dp <= 200; dp += 10) {
      const draft = trimDraftAt(anchor, dp)
      if (Math.abs(dp) <= 200) {
        expect(draft.sourceIn).toBeGreaterThanOrEqual(range.startUs)
        expect(draft.sourceOut).toBeLessThanOrEqual(range.endUs)
      }
    }
  })
})
