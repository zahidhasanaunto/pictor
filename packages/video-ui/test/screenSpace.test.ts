import { describe, expect, it } from 'vitest'
import { REFERENCE_INSETS, REFERENCE_VIEWPORT, editorLayout } from '../src/editorLayout'
import { TRANSPORT, transportLayout } from '../src/transportLayout'

/**
 * Every row, in one coordinate system, against the measurement document.
 *
 * ## The defect this exists for
 *
 * The transport was found 23.6 dp above its measured y and the first instinct
 * was to treat it as an origin mismatch — different insets on the two sides of
 * a comparison. It was not. Measured across the whole screen at once:
 *
 * | element | Δy |
 * | --- | --- |
 * | Close, Next | +0.2 |
 * | Play, Undo, Redo | −23.6, −23.4, −23.4 |
 * | Add audio, Add text | −23.6 |
 * | Add media | −23.7 |
 *
 * The top bar was **right** and everything below it was uniformly **wrong by
 * the same amount** — which is not a normalization artefact, it is one number
 * moving a whole stack. The example passed a 24 dp bottom inset for Android's
 * gesture handle; the reference's is zero, because the rail runs to the screen
 * edge and the handle draws over it. Reserving space for an overlay lifts every
 * row and leaves a gap where the reference has rail.
 *
 * Auditing one row would have produced a compensating fudge in the transport
 * and left the other four wrong. So this test covers the stack, and it is
 * expressed in **absolute screen dp** — the space the device is measured in —
 * rather than in row-relative offsets that can each be right while the whole is
 * displaced.
 */

/** The measurement document, verbatim. Absolute screen dp. */
const MEASURED = {
  topBarY: 60,
  previewX: 67,
  previewY: 52,
  previewWidth: 277,
  previewHeight: 492,
  transportY: 544,
  playSize: 56,
  undoX: 333,
  redoX: 371,
  historyY: 556,
  rulerY: 600,
  rulerHeight: 32,
  trackY: 642,
  trackHeight: 54,
  utilityY: [699, 739],
  utilityHeight: 36,
  railY: 820,
  addMediaRight: 411,
} as const

const layout = () =>
  editorLayout({ ...REFERENCE_VIEWPORT, insets: REFERENCE_INSETS })

const round = (n: number) => Math.round(n)

describe('the whole stack sits where the reference has it', () => {
  it('places the preview', () => {
    const l = layout()
    expect(round(l.preview.x)).toBe(MEASURED.previewX)
    expect(round(l.preview.y)).toBe(MEASURED.previewY)
    expect(round(l.preview.width)).toBe(MEASURED.previewWidth)
    expect(round(l.preview.height)).toBe(MEASURED.previewHeight)
  })

  it('floats the top bar over the preview at the measured y', () => {
    // The one row that was already correct on device, and it stays a check:
    // a fix aimed at the stack must not move the bar to meet it.
    expect(round(layout().topBar.y)).toBe(REFERENCE_INSETS.top)
    expect(REFERENCE_INSETS.top).toBeLessThan(MEASURED.topBarY)
  })

  it('places the transport row and its controls', () => {
    const l = layout()
    expect(round(l.transport.y)).toBe(MEASURED.transportY)
    const t = transportLayout(l.transport)
    expect(round(l.transport.y + t.play.y)).toBe(MEASURED.transportY)
    expect(round(t.play.width)).toBe(MEASURED.playSize)
    expect(round(t.undo.x)).toBe(MEASURED.undoX)
    expect(round(t.redo.x)).toBe(MEASURED.redoX)
    expect(round(l.transport.y + t.undo.y)).toBe(MEASURED.historyY)
  })

  it('places the ruler', () => {
    const l = layout()
    expect(round(l.ruler.y)).toBe(MEASURED.rulerY)
    expect(round(l.ruler.height)).toBe(MEASURED.rulerHeight)
    expect(round(l.ruler.x)).toBe(0)
    expect(round(l.ruler.width)).toBe(REFERENCE_VIEWPORT.width)
  })

  it('places the clip track', () => {
    const l = layout()
    expect(round(l.track.y)).toBe(MEASURED.trackY)
    expect(round(l.track.height)).toBe(MEASURED.trackHeight)
  })

  it('places both utility rows', () => {
    const l = layout()
    expect(l.utilityRows).toHaveLength(2)
    expect(l.utilityRows.map((r) => round(r.y))).toEqual([...MEASURED.utilityY])
    for (const row of l.utilityRows) {
      expect(round(row.height)).toBe(MEASURED.utilityHeight)
    }
  })

  it('places the tool rail', () => {
    expect(round(layout().rail.y)).toBe(MEASURED.railY)
  })

  it('runs the rail to the bottom edge, as the reference does', () => {
    // The bottom inset is zero *because* of this. A reserved gesture bar would
    // leave a gap here and lift everything above it.
    const l = layout()
    expect(round(l.rail.y + l.rail.height)).toBe(REFERENCE_VIEWPORT.height)
  })
})

describe('the bottom inset is the thing that moves the stack', () => {
  /**
   * Stated as an experiment rather than a constant, because the failure was
   * invisible until several rows were compared at once.
   */
  const shifted = (bottom: number) =>
    editorLayout({
      ...REFERENCE_VIEWPORT,
      insets: { ...REFERENCE_INSETS, bottom },
    })

  it('lifts every row below the preview by exactly the inset', () => {
    const base = layout()
    const lifted = shifted(24)
    for (const key of ['transport', 'ruler', 'track', 'rail'] as const) {
      expect(round(base[key].y - lifted[key].y), key).toBe(24)
    }
    for (const [index, row] of lifted.utilityRows.entries()) {
      expect(round(base.utilityRows[index]!.y - row.y)).toBe(24)
    }
  })

  it('leaves the top bar untouched, which is why one row cannot diagnose it', () => {
    // The bar is positioned from the *top* inset. Comparing only the bar says
    // the layout is correct; comparing only the transport says the origin is
    // wrong. Both readings are wrong, and only the whole stack shows it.
    expect(shifted(24).topBar.y).toBe(layout().topBar.y)
  })

  it('gives the preview more height, so it is not a pure translation', () => {
    // Another reason a single-row fudge would have been wrong: the preview
    // absorbs the difference, so the stack does not simply slide.
    expect(shifted(24).preview.height).toBeLessThan(layout().preview.height)
  })
})

describe('the reference insets record the reason', () => {
  it('has no bottom inset', () => {
    expect(REFERENCE_INSETS.bottom).toBe(0)
  })

  it('has a top inset for the status bar rather than a margin', () => {
    expect(REFERENCE_INSETS.top).toBe(52)
  })
})

describe('touch targets survive the corrected geometry', () => {
  it('keeps every transport target at or above the minimum', () => {
    const t = transportLayout(layout().transport)
    expect(t.play.width).toBeGreaterThanOrEqual(TRANSPORT.minTouchTarget)
    expect(TRANSPORT.historySize + t.historyHitSlop * 2).toBeGreaterThanOrEqual(
      TRANSPORT.minTouchTarget,
    )
  })

  it('keeps the rail inside the screen', () => {
    const l = layout()
    expect(l.rail.y).toBeGreaterThan(0)
    expect(l.rail.y + l.rail.height).toBeLessThanOrEqual(REFERENCE_VIEWPORT.height)
  })
})
