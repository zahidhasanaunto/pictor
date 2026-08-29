/**
 * What the renderer must do with each frame it is handed.
 *
 * Extracted from the hook so the ordering rules are testable in Node. They are
 * easy to state and easy to get wrong, and both mistakes are silent:
 *
 * - Dispose the `SkImage` **before** retiring the slot. The image references
 *   the buffer; retiring first hands the buffer back while Skia may still read
 *   it.
 * - Never retire the frame currently on screen. "A newer frame exists" is not
 *   evidence the old one has stopped being drawn.
 *
 * @experimental
 */

export interface Displayed<Image> {
  slot: number
  image: Image
}

export interface Replacement<Image> {
  /** What to show now. */
  next: Displayed<Image>
  /** Image to dispose, then slot to retire — in that order. */
  release: Displayed<Image> | null
}

/**
 * Swap the displayed frame.
 *
 * Called on the render thread, so the previous frame's draw has completed by
 * the time the next callback runs and it can be released immediately. That is
 * only true *because* selection moved to the UI runtime; when this ran on the
 * JS thread the renderer could still be mid-draw and the release needed a lag.
 */
export function replaceDisplayed<Image>(
  current: Displayed<Image> | null,
  next: Displayed<Image>,
): Replacement<Image> {
  if (current && current.slot === next.slot) return { next: current, release: null }
  return { next, release: current }
}

/** Teardown: release whatever is on screen, once. */
export function releaseDisplayed<Image>(
  current: Displayed<Image> | null,
): Displayed<Image> | null {
  return current
}
