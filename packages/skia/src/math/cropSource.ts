/**
 * Where an image layer's crop window sits inside its own box.
 *
 * One implementation, used twice: `renderImageLayer` calls it to draw the
 * committed crop, and a host calls it from a worklet to drive a live preview of
 * an uncommitted one. Preview and committed therefore cannot disagree about
 * geometry, because there is only one piece of geometry.
 *
 * Everything here is a pure function of numbers and is marked `'worklet'` so
 * Reanimated can copy it to the UI thread. That takes no dependency on
 * Reanimated — the directive is an inert string without one.
 */

/**
 * A normalized window into the source image: 0..1 of its own width and height.
 *
 * @experimental
 */
export interface SourceCrop {
  x: number
  y: number
  width: number
  height: number
}

/**
 * One entry of a Skia `Group transform`. Exactly one key, as Skia requires.
 *
 * @experimental
 */
export type SourceTransform =
  | { scaleX: number }
  | { scaleY: number }
  | { translateX: number }
  | { translateY: number }

/*
  `zeroed` is defined above its caller, and must stay there.

  Reanimated's Babel plugin rewrites every `'worklet'` function *declaration*
  into `var f = factory({ ...captured })`, invoked where the declaration stood.
  That removes function hoisting and captures each referenced worklet **by
  value at that point**. A helper declared after its caller is therefore
  captured as `undefined`, and every call — on the JS thread as much as the UI
  one — fails with "undefined is not a function".

  Nothing in a plain Node test can see this: without the plugin these are
  ordinary hoisted declarations and the order does not matter. It cost a day on
  a device, where it looked like a broken Metro cache.
*/
/** -0 collapsed to 0; every other value, including NaN, passes through. */
function zeroed(value: number): number {
  'worklet'
  return value === 0 ? 0 : value
}

/**
 * The source-space transform that places a crop window in a layer's box.
 *
 * Returned in the shape Skia's `Group transform` takes, so it can be handed to
 * a `Group` directly or written into a shared value and animated. The order is
 * load-bearing: the scales compose before the translations, which is what makes
 * the offsets source pixels rather than box pixels.
 *
 * `scaleY` is derived independently only when the box was pixel-snapped.
 * Snapping can move the two axes by different sub-pixel amounts, and mapping
 * the whole crop onto the snapped rectangle is what stops the last row of
 * pixels sampling outside the window — the seam between two cells of a layout
 * grid, in practice.
 *
 * @experimental
 */
export function imageSourceTransform(
  crop: SourceCrop,
  intrinsic: { width: number; height: number },
  box: { width: number; height: number },
  /** True when the box was pixel-snapped, so its aspect may not match the crop's. */
  snapped: boolean,
): SourceTransform[] {
  'worklet'
  const sourceWidth = Math.max(1e-9, crop.width * intrinsic.width)
  const sourceHeight = Math.max(1e-9, crop.height * intrinsic.height)
  const scaleX = box.width / sourceWidth
  return [
    { scaleX },
    { scaleY: snapped ? box.height / sourceHeight : scaleX },
    // `zeroed` because negating an origin of 0 yields -0, which draws the same
    // but compares unequal to 0 — and these values end up in shared values that
    // hosts and tests do compare
    { translateX: zeroed(-crop.x * intrinsic.width) },
    { translateY: zeroed(-crop.y * intrinsic.height) },
  ]
}

/**
 * The drawn height of a layer of a given width, for a crop of a given aspect.
 *
 * A crop gesture only leaves the layer's box alone if it leaves the crop's
 * aspect alone — which a layout cell guarantees and a free crop does not. A
 * host driving a live preview can compare this against the box it started from:
 * if it has moved, the gesture is resizing the layer and a source-space
 * override cannot represent it.
 *
 * @experimental
 */
export function croppedBoxHeight(
  crop: SourceCrop,
  intrinsic: { width: number; height: number },
  boxWidth: number,
): number {
  'worklet'
  const width = Math.max(1e-6, intrinsic.width * crop.width)
  const height = Math.max(1e-6, intrinsic.height * crop.height)
  return (boxWidth * height) / width
}

/**
 * Whether two crop windows are the same one.
 *
 * Compared with a tolerance rather than by identity because a crop makes a
 * round trip through the document — dispatched, reduced, serialized in some
 * hosts — and comes back as a different object holding the same numbers. The
 * tolerance is far below a source pixel for any image anyone will edit, so it
 * cannot merge two crops a person could tell apart.
 *
 * @experimental
 */
export function sameCrop(a: SourceCrop, b: SourceCrop): boolean {
  'worklet'
  const EPSILON = 1e-9
  return (
    Math.abs(a.x - b.x) < EPSILON &&
    Math.abs(a.y - b.y) < EPSILON &&
    Math.abs(a.width - b.width) < EPSILON &&
    Math.abs(a.height - b.height) < EPSILON
  )
}
