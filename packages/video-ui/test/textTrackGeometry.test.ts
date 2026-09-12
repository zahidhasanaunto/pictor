import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  MIN_BAR_WIDTH,
  barDraftShift,
  dragToMicros,
  textBarRect,
  textBarRects,
} from '../src/textTrackGeometry'
import { assignOverlayLanes } from '@pictor-sdk/video-core'
import type { VideoOverlay } from '@pictor-sdk/video-core'

const ov = (id: string, start: number, duration: number): VideoOverlay =>
  ({
    id,
    type: 'text',
    start,
    duration,
    transform: { x: 0.5, y: 0.5, scale: 1, rotation: 0 },
    opacity: 1,
    data: { spans: [{ text: id }], align: 'center', maxWidth: 0.8 },
  }) as VideoOverlay

describe('bar geometry', () => {
  it('places a bar at its start, on the timeline’s scale', () => {
    // 40 px/s: one second in is 40 px, two seconds long is 80 px.
    const [lane] = assignOverlayLanes([ov('a', 1_000_000, 2_000_000)])
    const bar = textBarRect(lane!, 40)
    expect(bar.x).toBe(40)
    expect(bar.width).toBe(80)
  })

  it('carries the half-open span through unchanged', () => {
    const [lane] = assignOverlayLanes([ov('a', 1_000_000, 2_000_000)])
    const bar = textBarRect(lane!, 40)
    expect(bar.startUs).toBe(1_000_000)
    expect(bar.endUs).toBe(3_000_000)
  })

  it('widens a minimum-span bar to stay tappable without touching the document', () => {
    /*
      A one-millisecond overlay is 0.04 px at 40 px/s — invisible and
      impossible to hit. The drawn width is a floor; `startUs`/`endUs` still
      report the real span, and nothing reads the width back as a duration.
    */
    const [lane] = assignOverlayLanes([ov('a', 0, 1_000)])
    const bar = textBarRect(lane!, 40)
    expect(bar.width).toBe(MIN_BAR_WIDTH)
    expect(bar.endUs).toBe(1_000)
  })

  it('lays adjacent bars edge to edge with no gap and no overlap', () => {
    // The visual counterpart of the half-open rule: `[0,1s)` then `[1s,2s)`
    // must meet exactly, or a run of captions looks like it has seams.
    const bars = textBarRects(
      assignOverlayLanes([ov('a', 0, 1_000_000), ov('b', 1_000_000, 1_000_000)]),
      40,
    )
    expect(bars[0]!.x + bars[0]!.width).toBe(bars[1]!.x)
    expect(bars[0]!.lane).toBe(bars[1]!.lane)
  })

  it('gives overlapping bars different lanes', () => {
    const bars = textBarRects(
      assignOverlayLanes([ov('a', 0, 2_000_000), ov('b', 1_000_000, 2_000_000)]),
      40,
    )
    expect(bars[0]!.lane).not.toBe(bars[1]!.lane)
  })
})

describe('drag arithmetic', () => {
  it('converts pixels to microseconds on the timeline’s scale', () => {
    expect(dragToMicros(40, 40)).toBe(1_000_000)
    expect(dragToMicros(-20, 40)).toBe(-500_000)
  })

  it('refuses a zero or non-finite scale rather than dividing by it', () => {
    expect(dragToMicros(40, 0)).toBe(0)
    expect(dragToMicros(NaN, 40)).toBe(0)
  })

  it('shifts without resizing for a move', () => {
    const shift = barDraftShift(
      { start: 1_000_000, duration: 2_000_000 },
      { start: 2_000_000, duration: 2_000_000 },
      40,
    )
    expect(shift.translateX).toBe(40)
    expect(shift.widthDelta).toBe(0)
  })

  it('resizes without shifting for an end trim', () => {
    const shift = barDraftShift(
      { start: 1_000_000, duration: 2_000_000 },
      { start: 1_000_000, duration: 3_000_000 },
      40,
    )
    expect(shift.translateX).toBe(0)
    expect(shift.widthDelta).toBe(40)
  })

  it('shifts and resizes together for a start trim', () => {
    // The start edge moving left lengthens the bar and moves its origin, and
    // the two must be equal and opposite or the end edge visibly drifts.
    const shift = barDraftShift(
      { start: 1_000_000, duration: 2_000_000 },
      { start: 0, duration: 3_000_000 },
      40,
    )
    expect(shift.translateX).toBe(-40)
    expect(shift.widthDelta).toBe(40)
  })
})

/**
 * The architectural guard.
 *
 * The clip track's O(1) refactor removed one animated hook per clip; this
 * asserts the text track never grows the same shape. Source-level, because the
 * property is about how many hook *sites* exist, which no runtime assertion on
 * a rendered tree can distinguish from a project that happens to be small.
 */
describe('the track scales with one transform, not with the project', () => {
  const source = readFileSync(join(__dirname, '..', 'src', 'VideoTextTrack.tsx'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '')

  it('has exactly two animated style sites', () => {
    // One on the parent slider, one on a bar — and the bar's returns identity
    // for every overlay that is not the one being dragged.
    const sites = source.match(/useAnimatedStyle\(/g) ?? []
    expect(sites).toHaveLength(2)
  })

  it('slides the track through the shared expression', () => {
    // Not the arithmetic inlined again: the ruler and the clip track apply the
    // same call, and two copies is how a bar lands a pixel off.
    expect(source).toMatch(/trackTranslateX\(/)
  })

  it('reads the draft inside the worklet, not per bar in React', () => {
    // A bar that subscribed to the draft in React would re-render every bar on
    // every frame of a drag.
    expect(source).toMatch(/draft \? draft\.value : null/)
  })

  it('assigns lanes from the spans rather than from paint order', () => {
    expect(source).toMatch(/assignOverlayLanes\(/)
  })
})

/**
 * The bars must line up with the clips they annotate.
 *
 * A track correct relative to itself and wrong against everything else is the
 * failure this pins: the centred timeline puts the playhead at the middle of
 * the viewport, so timeline zero is half a screen in, and content placed at
 * `usToPx(start)` alone sits half a viewport to the left of the video.
 */
describe('alignment with the clip track', () => {
  it('places a bar where `centeredClipRect` would place the same span', async () => {
    const { centeredClipRect } = await import('@pictor-sdk/video-core')
    const view = { pxPerSecond: 105, widthPx: 1080, scrollPx: 0 }
    const leadingPad = view.widthPx / 2

    const [lane] = assignOverlayLanes([ov('a', 3_000_000, 2_000_000)])
    const bar = textBarRect(lane!, view.pxPerSecond)

    const clipSpan = centeredClipRect(
      {
        start: 3_000_000 as never,
        clip: {
          id: 'c',
          kind: 'video',
          source: { kind: 'uri', uri: 'x' },
          metadata: { duration: 2_000_000 as never },
          sourceIn: 0 as never,
          sourceOut: 2_000_000 as never,
          transform: { x: 0.5, y: 0.5, scale: 1, rotation: 0 },
          opacity: 1,
          speed: 1,
        },
      } as never,
      view as never,
    )

    // The bar's own x is content-space; the pad is what the track adds.
    expect(leadingPad + bar.x).toBeCloseTo(clipSpan.x, 5)
    expect(bar.width).toBeCloseTo(clipSpan.width, 5)
  })

  it('puts timeline zero half a viewport in, not at the left edge', () => {
    const [lane] = assignOverlayLanes([ov('a', 0, 1_000_000)])
    const bar = textBarRect(lane!, 105)
    expect(bar.x).toBe(0)
    // The measured defect: bar at screen x≈1 while the ruler's 0s was at 540.
    expect(1080 / 2 + bar.x).toBe(540)
  })
})

/**
 * No worklet may call across a package boundary.
 *
 * Measured on device: dragging a bar killed the process with
 * `com.facebook.jni.CppException: Object is not a function`, thrown from
 * `RNGestureHandlerEventDispatcher.onHandlerUpdate`. A `'worklet'` function
 * from another package is not linked at the call site, and on the UI runtime
 * that is a fatal exception rather than something a `try` can catch.
 *
 * `trackTranslateX` already carried this warning in prose — it is defined in
 * this package, duplicating one line of arithmetic, for exactly this reason.
 * Prose did not stop it happening, so this is the assertion.
 */
describe('worklets stay inside this package', () => {
  const source = readFileSync(join(__dirname, '..', 'src', 'VideoTextTrack.tsx'), 'utf8')

  /** The bodies of every function carrying the worklet directive. */
  const workletBodies = () => {
    const out: string[] = []
    let from = 0
    for (;;) {
      const at = source.indexOf("'worklet'", from)
      if (at < 0) break
      // To the end of the enclosing arrow body, approximated by the next
      // line that closes at the same indentation. Generous on purpose: a
      // false positive here is cheap and a false negative is a crash.
      out.push(source.slice(at, at + 900))
      from = at + 9
    }
    return out
  }

  const CROSS_PACKAGE = [
    'moveOverlaySpan',
    'trimOverlayStart',
    'trimOverlayEnd',
    'commitOverlaySpan',
    'assignOverlayLanes',
    'formatMicros',
    'overlayLaneCount',
  ]

  it('has worklets to check', () => {
    // Guards against the test passing because the parsing broke.
    expect(workletBodies().length).toBeGreaterThan(2)
  })

  it('calls no `@pictor-sdk/video-core` function from a worklet', () => {
    const offences: string[] = []
    for (const body of workletBodies()) {
      for (const name of CROSS_PACKAGE) {
        if (new RegExp(`\\b${name}\\s*\\(`).test(body)) offences.push(name)
      }
    }
    expect(offences).toEqual([])
  })

  it('derives the committed span on the JS runtime, not the UI one', () => {
    // The span math is reached through `runOnJS`, which is what makes the
    // timing rules callable at all.
    expect(source).toMatch(/runOnJS\(settle\)/)
  })

  it('keeps the live draft in pixels', () => {
    // A draft carrying a start and a duration would mean the rules had been
    // applied on the UI thread again.
    expect(source).toMatch(/deltaPx: number/)
  })
})
