import type { Micros } from '@pictor-sdk/video-core'

/**
 * Where the ruler's marks go, as arithmetic.
 *
 * The ruler is not a second scrolling surface. It draws a fixed set of marks
 * into the *same* translated container the clip track uses, so the two cannot
 * drift: there is one transform, `trackTranslateX`, and both the ruler and the
 * track are subject to it. A ruler that computed its own scroll would be right
 * on the frame it was written and wrong on the first frame the two calculations
 * rounded differently — and "the ticks lag the clips by a pixel" is the kind of
 * defect that survives a long time because it looks like a rendering artefact.
 *
 * The ticks are therefore generated for the **whole timeline**, once, and
 * memoised on duration and scale. Generating only the visible ones would mean
 * regenerating them as the playhead moves, which is a React render per frame —
 * the exact cost the UI-thread playhead exists to avoid.
 *
 * Pure, and free of React and React Native, so the interval choice and the label
 * arithmetic can be checked in Node.
 *
 * @experimental
 */

/** One mark. @experimental */
export interface RulerTick {
  timeUs: Micros
  /** Content x in the translated container, in dp. */
  x: number
  /** Present on labelled ticks only; minor ticks carry no text. */
  label?: string
  major: boolean
}

/**
 * Where a time sits in the centred content space.
 *
 * The same expression `centeredClipRect` uses for a clip's left edge, minus the
 * scroll — because the scroll is applied by the container transform, not here.
 * Sharing this is what keeps a tick and a clip boundary at the same time value
 * on the same pixel.
 *
 * @experimental
 */
export function centeredContentX(
  timeUs: Micros,
  pxPerSecond: number,
  widthPx: number,
): number {
  return widthPx / 2 + (timeUs * pxPerSecond) / 1_000_000
}

/**
 * The candidate intervals, in microseconds.
 *
 * Nice numbers only: a ruler marked every 3.7 seconds is arithmetically fine and
 * unreadable. Sub-second steps exist because a zoomed-in trim needs them, and
 * the minute steps because a five-minute project at low zoom would otherwise
 * carry hundreds of marks.
 */
const INTERVALS_US: readonly number[] = [
  100_000, 250_000, 500_000, 1_000_000, 2_000_000, 5_000_000, 10_000_000, 15_000_000,
  30_000_000, 60_000_000, 120_000_000, 300_000_000, 600_000_000,
]

/** Minimum gap between labelled marks, in dp. @experimental */
export const MIN_LABEL_SPACING = 56

/**
 * The most marks a ruler will draw for one timeline.
 *
 * Every mark is a view, and they all exist at once so that scrolling can be a
 * single transform. That trade is only sound while the count is bounded — an
 * hour-long project at low zoom asked for 721 before this existed.
 *
 * @experimental
 */
export const MAX_TICKS = 240

/**
 * The coarsest-looking interval that still fits the spacing.
 *
 * Chosen by pixels rather than by time, because the question the ruler answers
 * is "how far apart are these on screen" — the same project at two zoom levels
 * wants two different intervals.
 *
 * @experimental
 */
export function tickIntervalUs(
  pxPerSecond: number,
  minSpacingPx: number = MIN_LABEL_SPACING,
): Micros {
  const usable = pxPerSecond > 0 ? pxPerSecond : 1
  for (const interval of INTERVALS_US) {
    if ((interval / 1_000_000) * usable >= minSpacingPx) return interval
  }
  return INTERVALS_US[INTERVALS_US.length - 1]!
}

/**
 * A tick's label, in the reference's own shorthand.
 *
 * `5s` under ten seconds and `m:ss` above it, which is what the measured ruler
 * shows — a bare seconds count stops being readable the moment a project runs
 * past a minute.
 *
 * @experimental
 */
export function tickLabel(timeUs: Micros): string {
  const totalSeconds = timeUs / 1_000_000
  if (totalSeconds < 60) {
    // Sub-second intervals need a decimal; whole seconds must not show one.
    const text = Number.isInteger(totalSeconds)
      ? String(totalSeconds)
      : totalSeconds.toFixed(1)
    return `${text}s`
  }
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = Math.round(totalSeconds - minutes * 60)
  // A rounded 60 belongs to the next minute, not to `m:60`.
  if (seconds === 60) return `${minutes + 1}:00`
  return `${minutes}:${String(seconds).padStart(2, '0')}`
}

/** @experimental */
export interface RulerTicksInput {
  durationUs: Micros
  pxPerSecond: number
  /** The ruler's own width, for the centred origin. */
  widthPx: number
  minSpacingPx?: number
  /** Minor marks between labelled ones. Two by default, as measured. */
  minorPerMajor?: number
  /**
   * Generate only around this time, rather than the whole timeline.
   *
   * Omit it and every mark is produced, which is correct and — on a long
   * project — wasteful: a 58 s timeline at 40 px/s yields ~87 marks for the ~15
   * a 411 dp viewport can show, and all 87 are composited under the scroll
   * transform on every frame. Measured, that took a scrub's p99 from 8 ms to
   * 61 ms and its jank from 0.00% to 3.68%.
   *
   * Pass the playhead and the marks are limited to the viewport plus a margin.
   * Use {@link windowAnchorUs} to quantise it first, so the set changes a
   * couple of times per drag instead of on every sample.
   */
  aroundUs?: Micros
}

/**
 * Quantise a time to a stable window anchor.
 *
 * The point is hysteresis. Feeding the raw playhead into `aroundUs` would
 * produce a new tick array on every scrub sample — trading a compositing cost
 * for an allocation-and-reconcile cost, which is not a trade. Rounding to a
 * stride means the array is referentially stable until the playhead has moved a
 * meaningful distance, so React re-renders the marks a couple of times per drag.
 *
 * @experimental
 */
export function windowAnchorUs(playheadUs: Micros, widthPx: number, pxPerSecond: number): Micros {
  if (pxPerSecond <= 0) return 0
  // A third of a viewport: small enough that the margin is never exhausted
  // before the next anchor arrives, large enough to be rare.
  const strideUs = Math.max(1, Math.round(((widthPx / 3) / pxPerSecond) * 1_000_000))
  return Math.round(playheadUs / strideUs) * strideUs
}

/**
 * Every mark for a timeline, from zero to its end.
 *
 * Includes a mark exactly at the duration so the end of the project is readable;
 * without it a 58.4 s timeline marked every 5 s simply stops at 55 and the last
 * three seconds look like they are not there.
 *
 * @experimental
 */
export function rulerTicks(input: RulerTicksInput): RulerTick[] {
  const { durationUs, pxPerSecond, widthPx } = input
  if (durationUs <= 0 || pxPerSecond <= 0) return []

  const requested = tickIntervalUs(pxPerSecond, input.minSpacingPx)
  let minorPerMajor = Math.max(1, input.minorPerMajor ?? 2)

  /**
   * Coarsen until the whole timeline fits the budget.
   *
   * Generating every mark is what makes scrolling free — the container
   * transform does the work and no React render is involved — but "every mark"
   * has to stay bounded or a long project pays for it in views. An hour at
   * 8 px/s wanted 721 of them, which a test caught before a device did.
   *
   * Minor marks go first, since they carry no text and their absence is a
   * density change rather than lost information; only then does the labelled
   * interval step up. The alternative — windowing to the visible range —
   * would mean regenerating as the playhead moves, which is the per-frame
   * React render this design exists to avoid.
   */
  let major = requested
  const stepsFor = (m: number, per: number) => Math.floor(durationUs / (m / per)) + 2
  if (stepsFor(major, minorPerMajor) > MAX_TICKS) minorPerMajor = 1
  for (const candidate of INTERVALS_US) {
    if (candidate < major) continue
    major = candidate
    if (stepsFor(major, minorPerMajor) <= MAX_TICKS) break
  }
  const step = major / minorPerMajor

  /**
   * The span to generate, in whole steps.
   *
   * A viewport plus a full viewport of margin on each side, so a scrub can move
   * half a screen between anchors without ever reaching an unmarked edge.
   */
  let first = 0
  let last = Math.floor(durationUs / step)
  if (input.aroundUs !== undefined) {
    const marginUs = ((widthPx * 1.5) / pxPerSecond) * 1_000_000
    first = Math.max(0, Math.floor((input.aroundUs - marginUs) / step))
    last = Math.min(last, Math.ceil((input.aroundUs + marginUs) / step))
  }

  const ticks: RulerTick[] = []
  // Integer stepping: accumulating a float would drift the last tick of a long
  // timeline off the clip boundary it should line up with.
  for (let i = first; i <= last; i += 1) {
    const timeUs = i * step
    const isMajor = i % minorPerMajor === 0
    ticks.push({
      timeUs,
      x: centeredContentX(timeUs, pxPerSecond, widthPx),
      major: isMajor,
      ...(isMajor ? { label: tickLabel(timeUs) } : {}),
    })
  }

  // The end of the project, marked even when it is not on the interval — and
  // only when the window actually reaches it.
  const lastTick = ticks[ticks.length - 1]
  const windowReachesEnd = lastTick === undefined || last * step >= durationUs - step
  if (windowReachesEnd && (!lastTick || lastTick.timeUs < durationUs)) {
    ticks.push({
      timeUs: durationUs,
      x: centeredContentX(durationUs, pxPerSecond, widthPx),
      major: true,
      label: tickLabel(durationUs),
    })
  }
  return ticks
}
