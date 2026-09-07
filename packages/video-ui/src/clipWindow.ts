/**
 * Which clips get a filmstrip, and which merely get a rectangle.
 *
 * ## The measurement that forced this
 *
 * Seeding 100 clips killed the app before anything was even opened:
 * `Force removing ActivityRecord … app died, no saved state`. Bisected two at a
 * time, 24 survived at a 70 MB native heap and 100 did not. The cause was in the
 * timeline's own cull, which was guarded by `!animated` — and `animated` is true
 * whenever a playhead shared value is supplied, which the editor always does. So
 * every clip mounted a thumbnail strip regardless of the viewport. At two clips
 * that is invisible; at a hundred it is fatal.
 *
 * ## Geometry for all, strips for few
 *
 * Every clip keeps its rectangle. The shared transform needs the full content
 * width, the selection chrome has to land somewhere, and a clip that vanished
 * from the layout would move every clip after it. What is expensive is the
 * *filmstrip* — a dozen decoded bitmaps each — and that is what this bounds.
 *
 * ## Hysteresis, not a threshold
 *
 * A single boundary makes a clip mount and unmount on every pixel of a reversal,
 * which is exactly what ordinary playback and a hesitant scrub produce. So there
 * are two: a clip **enters** at `overscanPx` and only **leaves** past
 * `overscanPx + hysteresisPx`. Between them it is retained, so a small reversal
 * costs nothing.
 *
 * ## The case this cannot solve by culling
 *
 * At a low enough zoom a viewport can genuinely contain hundreds of clips, and
 * no viewport-based rule bounds that — the clips really are visible. Rather than
 * silently dropping them, {@link clipWindow} reports `budgetExceeded` and names
 * the subset that gets strips; the rest keep their rectangles and the caller
 * draws them plainly. A missing filmstrip is a degraded picture; a missing clip
 * is a wrong one.
 *
 * @experimental
 */

/**
 * A clip's horizontal extent at scroll zero, in pixels.
 *
 * Derived once on the JavaScript side from the placements the layout already
 * produced, so nothing here re-derives where a clip is: the only arithmetic
 * below is subtracting the scroll, which is what `centeredClipRect` does with
 * the same two numbers.
 *
 * @experimental
 */
export interface ClipExtent {
  /** `centeredClipRect(...).x` at `scrollPx === 0`. */
  startPx: number
  widthPx: number
}

/** @experimental */
export interface ClipWindowInput {
  extents: readonly ClipExtent[]
  scrollPx: number
  viewportWidthPx: number
  /** How far beyond the viewport a strip is mounted. */
  overscanPx: number
  /** Extra distance a strip must travel before it is released. */
  hysteresisPx: number
  /** The window from the previous evaluation, for hysteresis. */
  retained: ClipRange | null
  /**
   * A clip kept prepared regardless of position.
   *
   * The selected clip, or the one being trimmed. Its strip must not be released
   * mid-gesture, and selecting clip 100 from the accessible list has to prepare
   * it before the canvas arrives.
   */
  pinned?: number | null
  /**
   * The most strips to mount at once.
   *
   * A ceiling for the low-zoom case where the viewport honestly contains
   * hundreds of clips.
   */
  maxTiles?: number
  /**
   * The tiles from the previous evaluation.
   *
   * A retained tile keeps its slot unless a challenger is nearer the centre by
   * more than {@link tieSlackPx}. Without that margin two clips either side of
   * the centre exchange the last slot on every frame the scroll wobbles, at two
   * decodes per exchange and no visible difference.
   */
  retainedTiles?: readonly number[]
  /**
   * How much nearer a challenger must be to take a retained tile's slot.
   *
   * A margin rather than an equality test: exact ties almost never occur, and
   * the churn this prevents happens at fractions of a pixel either side of one.
   */
  tieSlackPx?: number
}

/** @experimental */
export interface ClipRange {
  /** Inclusive. `-1`/`-2` when nothing is in range. */
  first: number
  last: number
}

/** @experimental */
export interface ClipWindow extends ClipRange {
  /** Indices that get a filmstrip. Ordered, and never longer than `maxTiles`. */
  tiles: number[]
  /**
   * `true` when the viewport genuinely held more clips than the budget.
   *
   * Not an error: the clips outside `tiles` still have rectangles and are still
   * drawn. It says the picture is degraded rather than wrong.
   */
  budgetExceeded: boolean
}

const EMPTY: ClipRange = { first: -1, last: -2 }

/** Whether `[first,last]` names nothing. @experimental */
export function isEmptyRange(range: ClipRange): boolean {
  'worklet'
  return range.last < range.first
}

/** The indices intersecting the viewport grown by `margin`. */
function intersecting(
  extents: readonly ClipExtent[],
  scrollPx: number,
  viewportWidthPx: number,
  margin: number,
): ClipRange {
  'worklet'
  const lo = -margin
  const hi = viewportWidthPx + margin
  let first = -1
  let last = -2
  for (let i = 0; i < extents.length; i += 1) {
    const extent = extents[i]!
    const x = extent.startPx - scrollPx
    /*
      Half-open at the right, inclusive at the left.

      A clip whose right edge sits exactly on the boundary is *not* in view —
      its last pixel is the boundary pixel, which belongs to whatever is next.
      Getting this backwards mounts one extra strip at every edge, which is
      invisible until it is a hundred of them.
    */
    /*
      A zero-width clip is absent, not present.

      It occupies no pixels, so `x + 0 > lo` is true wherever it sits and it
      would mount a strip for a rectangle nobody can see. Found by a test that
      expected it to be absent and was right.
    */
    if (extent.widthPx > 0 && x + extent.widthPx > lo && x < hi) {
      if (first === -1) first = i
      last = i
    }
  }
  return { first, last }
}

/**
 * The clips to keep prepared, given where the timeline is now.
 *
 * Pure, and marked `'worklet'` so the same rule runs on the UI runtime during an
 * animated scroll and on the JavaScript side when it is not animated. One rule,
 * two runtimes — an animated timeline that culled differently from a still one
 * would mount a strip on release that was not there during the gesture.
 *
 * @experimental
 */
export function clipWindow(input: ClipWindowInput): ClipWindow {
  'worklet'
  const enter = intersecting(input.extents, input.scrollPx, input.viewportWidthPx, input.overscanPx)
  const keep = intersecting(
    input.extents,
    input.scrollPx,
    input.viewportWidthPx,
    input.overscanPx + input.hysteresisPx,
  )

  let first = enter.first
  let last = enter.last
  const previous = input.retained
  if (previous !== null && !isEmptyRange(previous) && !isEmptyRange(keep)) {
    /*
      Retained where the old window still overlaps the wider one.

      This is the hysteresis: a clip that has drifted past the overscan but not
      past the overscan *plus* the margin stays mounted, so a reversal of a few
      pixels — which is what a hesitant scrub and ordinary playback jitter
      produce — costs no mounting at all.
    */
    const heldFirst = Math.max(previous.first, keep.first)
    const heldLast = Math.min(previous.last, keep.last)
    if (heldLast >= heldFirst) {
      first = isEmptyRange(enter) ? heldFirst : Math.min(first, heldFirst)
      last = isEmptyRange(enter) ? heldLast : Math.max(last, heldLast)
    }
  }

  const pinned = input.pinned ?? null
  if (pinned !== null && pinned >= 0 && pinned < input.extents.length) {
    // Kept prepared wherever it is: releasing the strip under a running trim
    // would blank the thing being dragged.
    if (isEmptyRange({ first, last })) {
      first = pinned
      last = pinned
    } else {
      first = Math.min(first, pinned)
      last = Math.max(last, pinned)
    }
  }

  if (last < first) return { ...EMPTY, tiles: [], budgetExceeded: false }

  /*
    The budget, applied last, and spent nearest the centre.

    `first..last` is wide when a pinned clip is far away, and genuinely wide at a
    low zoom. What a person is looking at is the middle of the viewport, so that
    is what gets frames — index order would fill the left edge and leave the
    centre blank, which is the worst possible arrangement of the same budget.
  */
  const maxTiles = input.maxTiles ?? Number.POSITIVE_INFINITY
  const centre = input.viewportWidthPx / 2
  const held = input.retainedTiles ?? []

  const candidates: number[] = []
  for (let i = first; i <= last; i += 1) candidates.push(i)
  /*
    Distance from the centre, discounted for a tile already mounted.

    A bias rather than a comparison rule: a comparator that says "keep the held
    one unless the other is much nearer" is not transitive, and an intransitive
    comparator makes `sort` produce a different answer depending on the input
    order. Folding the margin into the key keeps the ordering total and gives
    exactly the hysteresis wanted.
  */
  const slack = input.tieSlackPx ?? 0
  const keyOf = (index: number): number => {
    const extent = input.extents[index]!
    const distance = Math.abs(extent.startPx - input.scrollPx + extent.widthPx / 2 - centre)
    return distance - (held.includes(index) ? slack : 0)
  }
  candidates.sort((a, b) => {
    // The pin first, always: it is the clip being trimmed or the one the person
    // just selected, and blanking it is the one thing the budget must not do.
    if (a === pinned) return -1
    if (b === pinned) return 1
    const ka = keyOf(a)
    const kb = keyOf(b)
    if (ka !== kb) return ka - kb
    return a - b
  })

  const tiles: number[] = []
  let budgetExceeded = false
  for (const index of candidates) {
    if (tiles.length >= maxTiles) {
      budgetExceeded = true
      break
    }
    tiles.push(index)
  }
  tiles.sort((a, b) => a - b)
  return { first, last, tiles, budgetExceeded }
}

/**
 * Whether two windows name the same thing.
 *
 * The publication gate: a UI-runtime reaction evaluates every frame and crosses
 * to JavaScript only when this says the answer changed. Without it the scroll
 * would cross the bridge at display cadence, which is the cost the whole
 * animated path exists to avoid.
 *
 * @experimental
 */
export function sameWindow(a: ClipWindow | null, b: ClipWindow | null): boolean {
  'worklet'
  if (a === null || b === null) return a === b
  if (a.first !== b.first || a.last !== b.last) return false
  if (a.tiles.length !== b.tiles.length) return false
  for (let i = 0; i < a.tiles.length; i += 1) {
    if (a.tiles[i] !== b.tiles[i]) return false
  }
  return true
}
