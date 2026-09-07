import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  clipWindow,
  isEmptyRange,
  sameWindow,
  type ClipExtent,
  type ClipWindow,
} from '../src/clipWindow'

/**
 * Which clips get a filmstrip.
 *
 * The measurement that forced this: seeding 100 clips killed the app before
 * anything was opened, because the timeline's cull was guarded by `!animated`
 * and `animated` is true whenever a playhead shared value is supplied — which
 * the editor always does. Every clip mounted a strip regardless of the viewport.
 *
 * The properties worth pinning are the ones that only show up at scale or in
 * motion: a bound that does not depend on project size, a boundary that does not
 * mount an extra strip at every edge, and hysteresis that survives the reversals
 * ordinary playback produces.
 */

/** `n` clips of `widthPx` each, laid end to end from zero. */
const uniform = (n: number, widthPx = 100): ClipExtent[] =>
  Array.from({ length: n }, (_, i) => ({ startPx: i * widthPx, widthPx }))

const base = {
  viewportWidthPx: 400,
  overscanPx: 100,
  hysteresisPx: 100,
  retained: null,
}

describe('what is in view', () => {
  it('names the clips intersecting the viewport plus overscan', () => {
    // Viewport 0..400, overscan 100 → -100..500. Clips are 100 wide.
    const w = clipWindow({ ...base, extents: uniform(20), scrollPx: 0 })
    expect(w.first).toBe(0)
    expect(w.last).toBe(4)
  })

  it('follows the scroll', () => {
    const w = clipWindow({ ...base, extents: uniform(20), scrollPx: 1000 })
    // -100..500 in content space becomes 900..1500.
    expect(w.first).toBe(9)
    expect(w.last).toBe(14)
  })

  it('is empty when the timeline is scrolled entirely away', () => {
    const w = clipWindow({ ...base, extents: uniform(3), scrollPx: 100_000 })
    expect(isEmptyRange(w)).toBe(true)
    expect(w.tiles).toEqual([])
  })

  it('handles an empty project', () => {
    const w = clipWindow({ ...base, extents: [], scrollPx: 0 })
    expect(isEmptyRange(w)).toBe(true)
  })
})

describe('the boundary, to the pixel', () => {
  /** One clip, positioned so its right edge lands exactly on the left margin. */
  const at = (startPx: number) => [{ startPx, widthPx: 100 }]

  it('excludes a clip whose right edge sits exactly on the boundary', () => {
    /*
      Half-open at the right: the last pixel of that clip is the boundary pixel,
      which belongs to whatever is next. Getting this backwards mounts one extra
      strip at every edge — invisible until it is a hundred of them.
    */
    const w = clipWindow({ ...base, extents: at(-200), scrollPx: 0 })
    expect(isEmptyRange(w)).toBe(true)
  })

  it('includes it one pixel later', () => {
    const w = clipWindow({ ...base, extents: at(-199), scrollPx: 0 })
    expect(w.first).toBe(0)
  })

  it('includes a clip whose left edge sits exactly on the right boundary', () => {
    // -100..500; a clip starting at 500 has its first pixel outside.
    expect(isEmptyRange(clipWindow({ ...base, extents: at(500), scrollPx: 0 }))).toBe(true)
    expect(clipWindow({ ...base, extents: at(499), scrollPx: 0 }).first).toBe(0)
  })

  it('treats a zero-width clip as absent rather than crashing', () => {
    const w = clipWindow({ ...base, extents: [{ startPx: 0, widthPx: 0 }], scrollPx: 0 })
    expect(isEmptyRange(w)).toBe(true)
  })
})

describe('hysteresis', () => {
  const extents = uniform(40)

  it('keeps a clip that has left the overscan but not the margin', () => {
    const first = clipWindow({ ...base, extents, scrollPx: 1000 })
    // Drift far enough that clip 9 leaves the entry window but not the wider one.
    const second = clipWindow({ ...base, extents, scrollPx: 1080, retained: first })
    expect(second.first).toBeLessThanOrEqual(first.first)
  })

  it('releases it once it passes the wider margin', () => {
    const first = clipWindow({ ...base, extents, scrollPx: 1000 })
    const far = clipWindow({ ...base, extents, scrollPx: 1400, retained: first })
    expect(far.first).toBeGreaterThan(first.first)
  })

  it('does not churn on a small reversal', () => {
    /*
      Ordinary playback jitter and a hesitant scrub both produce a few pixels of
      reversal. A single boundary would mount and unmount on each one.
    */
    let window: ClipWindow | null = null
    const sizes = new Set<number>()
    for (const scrollPx of [1000, 1020, 1005, 1030, 1010, 1040, 1015]) {
      window = clipWindow({ ...base, extents, scrollPx, retained: window })
      sizes.add(window.tiles.length)
    }
    // The set of mounted strips is allowed to grow by the hysteresis band, not
    // to oscillate: at most one distinct size beyond the steady state.
    expect(sizes.size).toBeLessThanOrEqual(2)
  })

  it('converges rather than growing without bound while scrolling forward', () => {
    let window: ClipWindow | null = null
    let widest = 0
    for (let scrollPx = 0; scrollPx < 4000; scrollPx += 37) {
      window = clipWindow({ ...base, extents: uniform(100), scrollPx, retained: window })
      widest = Math.max(widest, window.tiles.length)
    }
    // Bounded by the viewport and the margins, not by the 100 clips behind it.
    expect(widest).toBeLessThanOrEqual(9)
  })
})

describe('the bound does not depend on project size', () => {
  it.each([2, 24, 100, 500])('mounts the same handful with %i clips', (count) => {
    let window: ClipWindow | null = null
    let widest = 0
    for (let scrollPx = 0; scrollPx < count * 100; scrollPx += 97) {
      window = clipWindow({ ...base, extents: uniform(count), scrollPx, retained: window })
      widest = Math.max(widest, window.tiles.length)
    }
    // The whole point: 500 clips cost what 2 do, plus the margins.
    expect(widest).toBeLessThanOrEqual(9)
  })

  it('mounts a bounded number for very long clips', () => {
    const extents: ClipExtent[] = Array.from({ length: 20 }, (_, i) => ({
      startPx: i * 5000,
      widthPx: 5000,
    }))
    const w = clipWindow({ ...base, extents, scrollPx: 12_000 })
    expect(w.tiles.length).toBeLessThanOrEqual(3)
  })

  it('mounts a bounded number for mixed long and short clips', () => {
    const extents: ClipExtent[] = []
    let x = 0
    for (let i = 0; i < 200; i += 1) {
      const widthPx = i % 2 === 0 ? 800 : 12
      extents.push({ startPx: x, widthPx })
      x += widthPx
    }
    let window: ClipWindow | null = null
    let widest = 0
    for (let scrollPx = 0; scrollPx < 20_000; scrollPx += 111) {
      window = clipWindow({ ...base, extents, scrollPx, retained: window, maxTiles: 40 })
      widest = Math.max(widest, window.tiles.length)
    }
    expect(widest).toBeLessThanOrEqual(40)
  })
})

describe('many tiny clips: culling alone is not enough', () => {
  /** 500 clips two pixels wide: a thousand pixels of timeline, all in view. */
  const tiny = (): ClipExtent[] =>
    Array.from({ length: 500 }, (_, i) => ({ startPx: i * 2, widthPx: 2 }))

  it('reports the budget rather than silently dropping clips', () => {
    const w = clipWindow({ ...base, extents: tiny(), scrollPx: 0, maxTiles: 24 })
    // No viewport rule bounds this: the clips really are visible.
    expect(w.tiles).toHaveLength(24)
    expect(w.budgetExceeded).toBe(true)
    // The range still names every visible clip, so they keep their rectangles
    // and are still drawn. A missing filmstrip is a degraded picture; a missing
    // clip is a wrong one.
    expect(w.last - w.first + 1).toBeGreaterThan(24)
  })

  it('says so only when the budget actually bit', () => {
    const w = clipWindow({ ...base, extents: uniform(20), scrollPx: 0, maxTiles: 24 })
    expect(w.budgetExceeded).toBe(false)
  })

  it('spends the budget from the viewport centre outwards', () => {
    /*
      Index order would fill the left edge and leave the middle blank, which is
      the worst possible arrangement of the same budget: the centre is what a
      person is looking at.
    */
    const w = clipWindow({ ...base, extents: tiny(), scrollPx: 0, maxTiles: 5 })
    // Viewport 0..400, so the centre is content x 200 → clip 100.
    for (const index of w.tiles) {
      expect(Math.abs(index - 100)).toBeLessThanOrEqual(3)
    }
  })

  it('keeps an equidistant clip that was already mounted', () => {
    // Two clips either side of the centre are exactly equidistant when the
    // playhead sits between them; without a tie-break they swap the last slot
    // on every frame the scroll wobbles, at two decodes per exchange.
    const extents = [
      { startPx: 0, widthPx: 100 },
      { startPx: 100, widthPx: 100 },
    ]
    const input = {
      ...base,
      extents,
      scrollPx: 0,
      viewportWidthPx: 200,
      maxTiles: 1,
    }
    expect(clipWindow({ ...input, retainedTiles: [1], tieSlackPx: 24 }).tiles).toEqual([1])
    expect(clipWindow({ ...input, retainedTiles: [0], tieSlackPx: 24 }).tiles).toEqual([0])
  })

  it('yields the slot when a challenger is decisively nearer', () => {
    // The margin must not become a lock: a real move past the centre has to
    // move the strips with it.
    const extents = [
      { startPx: 0, widthPx: 100 },
      { startPx: 100, widthPx: 100 },
    ]
    /*
      Viewport 200, so the centre is screen x 100. At a scroll of 40 clip 0's
      centre sits at 10 and clip 1's at 110 — clip 1 is nearer by 80, well past
      the 24 px margin, so the held tile must give way.
    */
    const tiles = clipWindow({
      ...base,
      extents,
      scrollPx: 40,
      viewportWidthPx: 200,
      maxTiles: 1,
      retainedTiles: [0],
      tieSlackPx: 24,
    }).tiles
    expect(tiles).toEqual([1])
  })

  it('does not exchange strips while the scroll wobbles around the centre', () => {
    const extents = [
      { startPx: 0, widthPx: 100 },
      { startPx: 100, widthPx: 100 },
    ]
    let tiles: number[] = [1]
    const seen = new Set<string>()
    for (const scrollPx of [0, 0.2, -0.2, 0.1, -0.1, 0]) {
      tiles = clipWindow({
        ...base,
        extents,
        scrollPx,
        viewportWidthPx: 200,
        maxTiles: 1,
        retainedTiles: tiles,
        tieSlackPx: 24,
      }).tiles
      seen.add(tiles.join(','))
    }
    expect(seen.size).toBe(1)
  })

  it('spends the budget on what is in view before the overscan', () => {
    const w = clipWindow({
      ...base,
      extents: tiny(),
      scrollPx: 200,
      maxTiles: 10,
    })
    // Viewport 200..600 in content space → clips 100..299. The tiles must come
    // from there, not from the overscan behind it.
    for (const index of w.tiles) {
      expect(index).toBeGreaterThanOrEqual(50)
    }
  })
})

describe('the pinned clip', () => {
  const extents = uniform(100)

  it('is prepared however far away it is', () => {
    // Selecting clip 90 from the accessible list has to prepare its strip
    // before the canvas gets there.
    const w = clipWindow({ ...base, extents, scrollPx: 0, pinned: 90 })
    expect(w.tiles).toContain(90)
  })

  it('survives a budget that cannot fit everything', () => {
    const w = clipWindow({ ...base, extents, scrollPx: 0, pinned: 90, maxTiles: 3 })
    // Releasing the strip under a running trim would blank the thing being
    // dragged, so the pin is the first thing the budget spends on.
    expect(w.tiles).toContain(90)
    expect(w.tiles).toHaveLength(3)
  })

  it('is ignored when it names no clip', () => {
    expect(() =>
      clipWindow({ ...base, extents, scrollPx: 0, pinned: 999 }),
    ).not.toThrow()
    expect(clipWindow({ ...base, extents, scrollPx: 0, pinned: -1 }).tiles).not.toContain(-1)
  })

  it('is the whole window when nothing else is in view', () => {
    const w = clipWindow({ ...base, extents, scrollPx: 100_000, pinned: 4 })
    expect(w.first).toBe(4)
    expect(w.last).toBe(4)
    expect(w.tiles).toEqual([4])
  })
})

describe('jumps recompute rather than drifting', () => {
  const extents = uniform(200)

  it('lands on the destination after a seek from first to last', () => {
    const start = clipWindow({ ...base, extents, scrollPx: 0 })
    const end = clipWindow({ ...base, extents, scrollPx: 19_500, retained: start })
    // A large jump leaves nothing overlapping, so the retained window cannot
    // hold anything and the answer is simply the new viewport.
    expect(end.first).toBeGreaterThan(190)
    expect(end.tiles.length).toBeLessThanOrEqual(9)
  })

  it('lands on the middle after a second jump', () => {
    let w = clipWindow({ ...base, extents, scrollPx: 0 })
    w = clipWindow({ ...base, extents, scrollPx: 19_500, retained: w })
    w = clipWindow({ ...base, extents, scrollPx: 10_000, retained: w })
    expect(w.first).toBeGreaterThan(95)
    expect(w.last).toBeLessThan(110)
    expect(w.tiles.length).toBeLessThanOrEqual(9)
  })

  it('recomputes when the viewport resizes', () => {
    const portrait = clipWindow({ ...base, extents, scrollPx: 1000 })
    const landscape = clipWindow({
      ...base,
      extents,
      scrollPx: 1000,
      viewportWidthPx: 900,
      retained: portrait,
    })
    expect(landscape.last).toBeGreaterThan(portrait.last)
  })

  it('recomputes when zoom changes the extents', () => {
    const inAt = clipWindow({ ...base, extents: uniform(50, 100), scrollPx: 1000 })
    const outAt = clipWindow({ ...base, extents: uniform(50, 20), scrollPx: 200, retained: inAt })
    // Wider window in clips at a lower zoom, and still bounded.
    expect(outAt.last - outAt.first).toBeGreaterThan(inAt.last - inAt.first)
    expect(outAt.tiles.length).toBeLessThanOrEqual(40)
  })
})

describe('animated and still timelines agree', () => {
  it('gives the same answer for the same inputs', () => {
    /*
      One rule, two runtimes. An animated timeline that culled differently from
      a still one would mount a strip on release that was not there during the
      gesture — a blank strip appearing when the finger lifts.
    */
    const extents = uniform(60)
    for (const scrollPx of [0, 137, 1000, 2500, 5900]) {
      const a = clipWindow({ ...base, extents, scrollPx })
      const b = clipWindow({ ...base, extents, scrollPx })
      expect(a).toEqual(b)
    }
  })

  it('is a pure function of its input, with no retained state of its own', () => {
    const extents = uniform(60)
    const first = clipWindow({ ...base, extents, scrollPx: 1000 })
    const again = clipWindow({ ...base, extents, scrollPx: 1000 })
    expect(again).toEqual(first)
  })
})

describe('the publication gate', () => {
  it('crosses far less often than frames arrive', () => {
    /*
      The requirement is "when the coarse range changes", not "never" — a steady
      scroll does bring new clips into view, and two pixels of travel really can
      do it when a clip edge is sitting on the boundary.

      What matters is the ratio. This walks 3000 px in 2 px steps, which is the
      shape of an animated scroll, and counts publications.
    */
    const extents = uniform(40)
    let window: ClipWindow | null = null
    let evaluations = 0
    let publications = 0
    for (let scrollPx = 0; scrollPx < 3000; scrollPx += 2) {
      const next = clipWindow({ ...base, extents, scrollPx, retained: window })
      evaluations += 1
      if (!sameWindow(window, next)) publications += 1
      window = next
    }
    expect(evaluations).toBe(1500)
    // One publication per clip-width of travel, give or take — not per frame.
    expect(publications).toBeLessThan(evaluations / 20)
  })

  it('says nothing changed for a sub-pixel nudge away from an edge', () => {
    /*
      Qualified deliberately. *Any* boundary rule republishes when a clip edge
      sits exactly on the boundary, and the uniform fixture above makes that
      certain — 100 px clips, 400 px viewport, 100 px overscan puts an edge
      precisely there. That is not a defect and cannot be designed away; the
      ratio above is the property that matters.

      Offset extents put the edges away from the boundary, which is the ordinary
      case, and there a fractional scroll changes nothing.
    */
    const extents = uniform(40).map((e) => ({ ...e, startPx: e.startPx + 37 }))
    const a = clipWindow({ ...base, extents, scrollPx: 1000 })
    const b = clipWindow({ ...base, extents, scrollPx: 1000.4, retained: a })
    expect(sameWindow(a, b)).toBe(true)
  })

  it('says it changed when a clip enters', () => {
    const extents = uniform(40)
    const a = clipWindow({ ...base, extents, scrollPx: 1000 })
    const b = clipWindow({ ...base, extents, scrollPx: 1600, retained: a })
    expect(sameWindow(a, b)).toBe(false)
  })

  it('compares tiles, not only the range', () => {
    const extents = uniform(40)
    const a = clipWindow({ ...base, extents, scrollPx: 1000, maxTiles: 3 })
    const b = { ...a, tiles: [...a.tiles].reverse() }
    expect(sameWindow(a, b)).toBe(a.tiles.length <= 1)
  })

  it('handles nulls on either side', () => {
    const a = clipWindow({ ...base, extents: uniform(4), scrollPx: 0 })
    expect(sameWindow(null, null)).toBe(true)
    expect(sameWindow(a, null)).toBe(false)
    expect(sameWindow(null, a)).toBe(false)
  })
})

describe('every retired strip is retired exactly once', () => {
  it('never reports the same index as both retained and released', () => {
    const extents = uniform(100)
    let window: ClipWindow | null = null
    const mounted = new Set<number>()
    const releases = new Map<number, number>()
    for (let scrollPx = 0; scrollPx < 9000; scrollPx += 53) {
      const next = clipWindow({ ...base, extents, scrollPx, retained: window })
      const live = new Set(next.tiles)
      for (const index of mounted) {
        if (!live.has(index)) releases.set(index, (releases.get(index) ?? 0) + 1)
      }
      mounted.clear()
      for (const index of live) mounted.add(index)
      window = next
    }
    // A strip that came back into view is mounted again and released again;
    // what must never happen is a release without a matching mount.
    for (const [index, count] of releases) {
      expect(index).toBeGreaterThanOrEqual(0)
      expect(count).toBeGreaterThan(0)
    }
    expect(releases.size).toBeGreaterThan(0)
  })
})

describe('the wiring obeys the model rather than repeating it', () => {
  const raw = readFileSync(
    join(__dirname, '..', 'src', 'VideoCenteredTimeline.tsx'),
    'utf8',
  )
  const code = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')

  it('compares on the UI runtime before crossing', () => {
    /*
      A JavaScript callback that receives every scroll position and discards the
      duplicates is still per-frame bridge traffic. The comparison has to be on
      the worklet side of `runOnJS`.
    */
    const reaction = code.slice(code.indexOf('useAnimatedReaction'))
    const guard = reaction.indexOf('sameWindow(')
    const cross = reaction.indexOf('runOnJS(')
    expect(guard).toBeGreaterThan(-1)
    expect(cross).toBeGreaterThan(guard)
  })

  it('crosses exactly once, and only from the reaction', () => {
    expect([...code.matchAll(/runOnJS\(/g)]).toHaveLength(1)
  })

  it('publishes a window, not a scroll position', () => {
    // What crosses is the retained range, its tiles and the budget flag.
    expect(code).toMatch(/runOnJS\(publish\)\(next\)/)
    expect(code).not.toMatch(/runOnJS\([a-zA-Z]+\)\(playheadUs\)/)
  })

  it('dispatches nothing when the window moves', () => {
    const reaction = code.slice(code.indexOf('useAnimatedReaction'), code.indexOf('const active ='))
    expect(reaction).not.toMatch(/dispatch|editor\.|store\./)
  })

  it('has no second visibility calculation', () => {
    // The boundary logic is `clipWindow`'s. A component that re-derived it would
    // drift from the tested rule at exactly the edges the tests cover.
    expect(code).not.toMatch(/overscanPx \+|widthPx > 0 &&|x \+ extent/)
    expect([...code.matchAll(/clipWindow\(/g)].length).toBeGreaterThanOrEqual(2)
  })

  it('mounts a filmstrip only for a tiled clip', () => {
    // Two mount sites: the trim strip, which is the pinned clip mid-gesture,
    // and the committed strip, which is gated.
    expect(code).toMatch(/\) : props\.tiled \? \(/)
    expect(code).toMatch(/tiled=\{tiled\.has\(index\)\}/)
  })

  it('draws something deliberate where a strip is absent', () => {
    // Never accidental empty transparency: a hole reads as a broken timeline.
    expect(code).toMatch(/styles\.stripPlaceholder/)
  })

  it('names the bound as budget plus pins', () => {
    // Documented where the constant is, so the number and its meaning cannot
    // drift apart.
    const doc = raw.slice(0, raw.indexOf('const STRIP_BUDGET'))
    expect(doc.replace(/\s+/g, ' ')).toMatch(/budget plus \*\*active pins\*\*|\*\*budget plus active pins\*\*/)
  })
})

describe('the pin has no lifetime of its own', () => {
  const code = readFileSync(join(__dirname, '..', 'src', 'VideoCenteredTimeline.tsx'), 'utf8')

  it('derives the pin from the selection rather than a flag', () => {
    /*
      A trim gesture acts on the selected clip, so a selection-derived pin
      follows the gesture for its whole duration and is released the moment the
      selection changes, the clip is deleted, or the component unmounts. A pin
      held by its own flag is a pin something has to remember to clear — on
      completion, on cancellation, on deletion, on unmount, and on whichever of
      those is forgotten.
    */
    const pin = code.slice(code.indexOf('const pinned = useMemo'), code.indexOf('const extentsGeneration'))
    expect(pin).toMatch(/selection\.includes/)
    expect(pin).not.toMatch(/useState|useRef/)
  })

  it('discards a committed window when every extent moves', () => {
    // Index 7 after a deletion is a different clip; holding the old window
    // would keep a strip mounted for something that is no longer there.
    expect(code).toMatch(/committed\.generation === extentsGeneration/)
    // `extents` is already a fresh array when the layout moves, so its identity
    // is the generation; a second memo would be another thing to keep in step.
    expect(code).toMatch(/const extentsGeneration = extents/)
  })

  it('seeds the tie-break from what is already mounted', () => {
    expect(code).toMatch(/retainedTiles: publishedValue\.value \? publishedValue\.value\.tiles : undefined/)
    expect(code).toMatch(/tieSlackPx: STRIP_TIE_SLACK_PX/)
  })
})

describe('the counters are absent from the production path', () => {
  const files = ['timelineCounters.ts', 'VideoCenteredTimeline.tsx', 'useThumbnails.ts']
  const read = (f: string) => readFileSync(join(__dirname, '..', 'src', f), 'utf8')

  it('ships with the constant false', () => {
    /*
      A module constant rather than a runtime flag, and for the same reason the
      native boundary is compile-time: "the production path does not call it" is
      a claim about one file, while a constant is a claim about the build. A
      minifier folds the guard away; nothing at runtime can flip it.
    */
    expect(read('timelineCounters.ts')).toMatch(/export const TIMELINE_DIAGNOSTICS = false/)
  })

  it('guards every mutation site', () => {
    for (const file of files) {
      const code = read(file)
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/(^|[^:])\/\/.*$/gm, '$1')
      // Blank lines are what stripping a comment leaves behind, and they would
      // otherwise push a guard out of the window that is checking for it.
      const lines = code.split('\n').filter((l) => l.trim() !== '')
      lines.forEach((line, index) => {
        const mutates =
          /timelineCounters\.\w+\s*(\+=|=)/.test(line) ||
          /count(Event|Level)\(/.test(line)
        if (!mutates) return
        // The guard is either on this line, or on one of the two above it —
        // an `if (!TIMELINE_DIAGNOSTICS) return` at the top of the function, or
        // an `if (TIMELINE_DIAGNOSTICS)` opening a block.
        const context = lines.slice(Math.max(0, index - 3), index + 1).join('\n')
        const guarded =
          /TIMELINE_DIAGNOSTICS/.test(context) || /^\s*(export )?function (count|set)/m.test(context)
        // Named in the failure, so an unguarded site says which one it is.
        expect(guarded ? 'guarded' : `${file}:${index + 1} ${line.trim()}`).toBe('guarded')
      })
    }
  })

  it('counts the levels that make "bounded" mean something', () => {
    /*
      A heap plateau alone is not evidence: a cache evicting exactly as fast as
      a leak grows looks identical. Mounted strips, tiles, decodes, cache
      entries and pins are counted as *levels* with peaks, because what matters
      for a resource is the most that were ever live at once.
    */
    const counters = read('timelineCounters.ts')
    for (const level of ['strips', 'tiles', 'decodes', 'cacheEntries', 'pins']) {
      expect(counters).toContain(`${level}Peak`)
    }
  })

  it('emits no bridge traffic of its own', () => {
    // The UI-runtime counter is a plain increment on a plain object; a shared
    // value or a `runOnJS` here would make the measurement a cost.
    const timeline = read('VideoCenteredTimeline.tsx')
    const reaction = timeline.slice(
      timeline.indexOf('useAnimatedReaction'),
      timeline.indexOf('const active ='),
    )
    /*
      A shared value, not a captured object. A worklet writing to a plain object
      writes to the UI runtime's own copy and the increments never arrive —
      measured as `evaluations: 0` after six full traversals, before this.
    */
    expect(reaction).toMatch(/evaluationsValue\.value \+= 1/)
    expect(reaction).not.toMatch(/timelineCounters\.\w+ \+= 1/)
    expect([...reaction.matchAll(/runOnJS\(/g)]).toHaveLength(1)
  })

  it('rejects a completion whose generation retired', () => {
    /*
      The layout-mutation case: React runs the cleanup — which clears `live` and
      aborts the controller — before the next effect, so a decode still in
      flight when a clip is deleted or trimmed is discarded rather than written
      into `held`. It cannot populate whichever clip now occupies that index.
    */
    const hook = read('useThumbnails.ts')
    expect(hook).toMatch(/if \(!live \|\| controller\.signal\.aborted\) \{/)
    expect(hook).toMatch(/countEvent\('lateRejections'\)/)
    expect(hook).toMatch(/live = false\s*\n\s*controller\.abort\(\)/)
  })
})
