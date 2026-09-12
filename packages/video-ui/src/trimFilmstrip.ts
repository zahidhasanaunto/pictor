import type { Micros, VideoClip } from '@pictor-sdk/video-core'

/**
 * Source time ↔ filmstrip position. One mapping, used by every part of a trim.
 *
 * Reported on the device: dragging the **left** handle changed `sourceIn` and
 * the duration correctly, but the thumbnails stayed pinned to the old in-point,
 * so nobody could see which opening frames they were removing. The right handle
 * was fine.
 *
 * The reason is worth stating, because it is not a bug in any one expression.
 * The strip was laid out across the *committed* window and lived inside the clip
 * body, so when a start-edge draft slid the body the frames went with it — the
 * edge moved across the screen but never across the source. What a trim actually
 * needs is the opposite: the frames hold still in source time and the window
 * slides over them.
 *
 * So the strip is built once, at touch-down, across a range wider than the clip
 * — enough that either edge can move without running out of frames — and the
 * only thing that changes during the drag is where that strip sits under a
 * viewport bounded by the two draft edges. Both edges, the thumbnails and the
 * duration badge all reduce to the two functions below, because three
 * near-identical time-to-pixel expressions is how the handle and the frames came
 * to disagree in the first place.
 *
 * @experimental
 */

/** Where a filmstrip starts in source time, and how it scales. @experimental */
export interface FilmstripOrigin {
  /** Source time at content position zero. */
  startUs: Micros
  /** Source time at the strip's right end. */
  endUs: Micros
  /** The clip's rate: source time compresses by this on screen. */
  speed: number
  /** Timeline scale, in dp per second. */
  pxPerSecond: number
}

/**
 * Content position, in dp, of a source time.
 *
 * Source time divides by speed to become timeline time, then scales by
 * `pxPerSecond`. A 2× clip therefore draws a source second half as wide, which
 * is what makes its frames line up with a handle moving at screen speed.
 *
 * @experimental
 */
export function filmstripX(origin: FilmstripOrigin, sourceTimeUs: Micros): number {
  'worklet'
  const speed = origin.speed > 0 ? origin.speed : 1
  return ((sourceTimeUs - origin.startUs) / speed / 1_000_000) * origin.pxPerSecond
}

/** The inverse of {@link filmstripX}. @experimental */
export function filmstripSourceAt(origin: FilmstripOrigin, x: number): Micros {
  'worklet'
  const speed = origin.speed > 0 ? origin.speed : 1
  const pps = origin.pxPerSecond > 0 ? origin.pxPerSecond : 1
  return origin.startUs + (x / pps) * 1_000_000 * speed
}

/** How wide the whole strip is, in dp. @experimental */
export function filmstripWidth(origin: FilmstripOrigin): number {
  'worklet'
  return filmstripX(origin, origin.endUs)
}

/**
 * How far to slide the strip so `draftSourceInUs` sits at the viewport's left.
 *
 * The viewport is the clip body, whose left edge *is* the draft in-point — so
 * putting that frame at content position zero is the whole of the presentation.
 * On an end-edge drag the draft in-point never changes, so this is constant and
 * the beginning of the clip visibly holds still.
 *
 * @experimental
 */
export function filmstripTranslate(origin: FilmstripOrigin, draftSourceInUs: Micros): number {
  'worklet'
  return -filmstripX(origin, draftSourceInUs)
}

/**
 * The source range to decode for a drag.
 *
 * Wider than the clip on both sides, by at least one viewport, so a reversal has
 * frames already in hand rather than a gap that fills a moment later. Bounded
 * rather than the full legal range: a start edge may legally travel to source
 * zero, and on a long source decoding all of that to satisfy a gesture that will
 * move a few hundred milliseconds is work nobody asked for.
 *
 * The bound is on *decoding*, never on the model. A drag may still trim past the
 * end of the strip — the handle keeps moving and the command still commits;
 * only the frames run out, and the caller shows the last one it has.
 *
 * @experimental
 */
export function filmstripRange(
  clip: VideoClip,
  edge: 'start' | 'end',
  viewportPx: number,
  pxPerSecond: number,
): { startUs: Micros; endUs: Micros } {
  const speed = clip.speed > 0 ? clip.speed : 1
  const pps = pxPerSecond > 0 ? pxPerSecond : 1
  // One viewport of *source* time, which is what a viewport of screen covers at
  // this clip's rate.
  const overscanUs = Math.round((viewportPx / pps) * 1_000_000 * speed)
  const sourceEnd = clip.metadata.duration
  const startUs = Math.max(0, clip.sourceIn - overscanUs)
  const rawEnd = clip.sourceOut + overscanUs
  const endUs = sourceEnd === undefined ? rawEnd : Math.min(rawEnd, sourceEnd)
  void edge
  return { startUs, endUs: Math.max(endUs, startUs + 1) }
}
