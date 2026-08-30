/**
 * Where the editor's parts go, as arithmetic rather than constants.
 *
 * The reference measurements were taken on a 411 × 914 dp Pixel 7, and the
 * temptation is to write those numbers down. They are not written down. What is
 * kept is the *shape* they imply: a control stack of known heights at the
 * bottom, a top bar floating over the picture, and a preview that takes
 * everything left over while staying 9:16. On the reference viewport this
 * reproduces the measured layout exactly; on any other it keeps the proportions
 * instead of the pixels.
 *
 * One measured detail drives the whole arrangement. The reference preview is
 * 277 × 492 dp, and 492 × 9/16 = 276.75 — so the preview is **height-driven**:
 * it takes the space the controls leave and derives its width. A narrow screen
 * flips that, and the width becomes the constraint instead.
 *
 * A second detail is easy to miss and changes the structure: the top bar sits at
 * y 60 while the preview starts at y 52, so the bar **overlays the picture**
 * rather than sitting above it. Laying it out in the flow would steal 44 dp from
 * the preview on every screen.
 *
 * Pure, and free of React and React Native, so every viewport can be checked in
 * Node rather than by looking at three phones.
 *
 * @experimental
 */

/** A laid-out box, in dp. @experimental */
export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

/** Safe-area insets, as a host reports them. @experimental */
export interface EditorInsets {
  top: number
  bottom: number
  left: number
  right: number
}

/** No insets. For tests and for screens that manage their own. @experimental */
export const NO_INSETS: EditorInsets = { top: 0, bottom: 0, left: 0, right: 0 }

/**
 * The heights the control stack is built from.
 *
 * Every one is measured. They are tokens rather than literals at the call site
 * so a host can retheme the editor without recomputing the layout, and so the
 * arithmetic below reads as a description of the stack.
 *
 * @experimental
 */
export interface EditorSpacing {
  topBarHeight: number
  transportHeight: number
  rulerHeight: number
  /** Between the ruler and the clip track. */
  rulerToTrackGap: number
  trackHeight: number
  /** Between the clip track and the first utility row. */
  trackToUtilityGap: number
  /** The `Add audio` / `Add text` rows. */
  utilityRowHeight: number
  utilityRowGap: number
  /** Between the last utility row and the tool rail. */
  utilityToRailGap: number
  railHeight: number
  /** Minimum breathing room around the preview. */
  previewMargin: number
}

/** Measured on the reference viewport. @experimental */
export const DEFAULT_SPACING: EditorSpacing = {
  topBarHeight: 44,
  transportHeight: 56,
  rulerHeight: 32,
  rulerToTrackGap: 10,
  trackHeight: 54,
  trackToUtilityGap: 3,
  utilityRowHeight: 36,
  utilityRowGap: 4,
  utilityToRailGap: 45,
  // Icon, label and the padding around them: measured from y 820 to the bottom.
  railHeight: 94,
  previewMargin: 0,
}

/** The reference viewport the spacing was measured on. @experimental */
export const REFERENCE_VIEWPORT = { width: 411, height: 914 }

/**
 * The insets in force when the reference was measured.
 *
 * The measured preview starts at y 52, which is the status bar rather than a
 * margin — 136 px / 2.625. Recording it as an inset rather than a spacing token
 * is the difference between a layout that adapts to a notch and one that has a
 * Pixel 7's status bar baked into it. The bottom is zero because the rail runs
 * to the screen edge and the gesture handle is drawn over it.
 *
 * @experimental
 */
export const REFERENCE_INSETS: EditorInsets = { top: 52, bottom: 0, left: 0, right: 0 }

/** Reels aspect. The preview is fitted to it, never stretched. @experimental */
export const PREVIEW_ASPECT = 9 / 16

/** @experimental */
export interface EditorLayout {
  /** Floats over the preview; not part of the vertical flow. */
  topBar: Rect
  preview: Rect
  transport: Rect
  ruler: Rect
  track: Rect
  /** `Add audio`, then `Add text`. */
  utilityRows: Rect[]
  rail: Rect
  /** Where the control stack begins — the preview ends here. */
  controlsTop: number
}

/** @experimental */
export interface EditorLayoutInput {
  width: number
  height: number
  insets?: EditorInsets
  spacing?: Partial<EditorSpacing>
  /** How many utility rows to reserve. Two by default: audio and text. */
  utilityRows?: number
}

/**
 * Lay the editor out for a viewport.
 *
 * Bottom-up: the control stack has fixed heights, so it is placed first and the
 * preview receives what remains. That ordering is the point — a preview sized
 * first would push the controls off a short screen, and the controls are the
 * part that cannot shrink.
 *
 * @experimental
 */
export function editorLayout(input: EditorLayoutInput): EditorLayout {
  const insets = input.insets ?? NO_INSETS
  const s = { ...DEFAULT_SPACING, ...input.spacing }
  const rowCount = input.utilityRows ?? 2

  const left = insets.left
  const width = Math.max(0, input.width - insets.left - insets.right)
  const bottom = input.height - insets.bottom

  // The stack, measured from the bottom up.
  const railY = bottom - s.railHeight
  const rail: Rect = { x: left, y: railY, width, height: s.railHeight }

  const utilityBlockHeight =
    rowCount * s.utilityRowHeight + Math.max(0, rowCount - 1) * s.utilityRowGap
  const utilityTop = railY - s.utilityToRailGap - utilityBlockHeight
  const utilityRows: Rect[] = []
  for (let i = 0; i < rowCount; i++) {
    utilityRows.push({
      x: left,
      y: utilityTop + i * (s.utilityRowHeight + s.utilityRowGap),
      width,
      height: s.utilityRowHeight,
    })
  }

  const trackY = utilityTop - s.trackToUtilityGap - s.trackHeight
  const track: Rect = { x: left, y: trackY, width, height: s.trackHeight }

  const rulerY = trackY - s.rulerToTrackGap - s.rulerHeight
  const ruler: Rect = { x: left, y: rulerY, width, height: s.rulerHeight }

  const transportY = rulerY - s.transportHeight
  const transport: Rect = { x: left, y: transportY, width, height: s.transportHeight }

  const controlsTop = transportY

  // Whatever is left is the preview's, fitted to 9:16 inside it.
  const availableTop = insets.top + s.previewMargin
  const availableHeight = Math.max(0, controlsTop - availableTop)
  const availableWidth = Math.max(0, width - 2 * s.previewMargin)

  // Height-driven where there is room, width-driven where there is not. On the
  // reference viewport the first branch wins and reproduces 277 × 492.
  let previewHeight = availableHeight
  let previewWidth = previewHeight * PREVIEW_ASPECT
  if (previewWidth > availableWidth) {
    previewWidth = availableWidth
    previewHeight = previewWidth / PREVIEW_ASPECT
  }

  const preview: Rect = {
    x: left + (width - previewWidth) / 2,
    y: availableTop + (availableHeight - previewHeight) / 2,
    width: previewWidth,
    height: previewHeight,
  }

  // Over the picture, not above it.
  const topBar: Rect = { x: left, y: insets.top, width, height: s.topBarHeight }

  return { topBar, preview, transport, ruler, track, utilityRows, rail, controlsTop }
}
