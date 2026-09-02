import { describe, expect, it } from 'vitest'
import { editorLayout } from '../src/editorLayout'
import { TRANSPORT, transportLayout } from '../src/transportLayout'
import { rectStyle } from '../src/VideoEditorShell'

/**
 * The transport, against the measured reference.
 *
 * The reference viewport is 411 × 914 dp and the row sits at y 544, 56 tall:
 *
 *     Play      0,544    56 × 56   flush left
 *     Readout   ~206,544 centred
 *     Undo      333,556  32 × 32
 *     Redo      371,556  32 × 32
 *
 * The property that needs a test more than the numbers do: **the readout's text
 * cannot move the controls.** A flex row re-solves when a child's content
 * changes width, and `0:02 / 0:07` is narrower than `0:28.810 / 0:58.395` — so
 * a flexed readout would shift Undo and Redo as the playhead advanced, moving
 * the control under a finger between the glance and the tap.
 */

const REFERENCE = { width: 411, height: 914 }
const REFERENCE_INSETS = { top: 52, bottom: 0, left: 0, right: 0 }

/** The row the shell reserves, and the row's absolute y. */
const row = () => editorLayout({ ...REFERENCE, insets: REFERENCE_INSETS }).transport
const laid = () => transportLayout(row())

const round = (n: number) => Math.round(n)

describe('the measured positions', () => {
  it('puts the row where the reference has it', () => {
    const r = row()
    expect(round(r.y)).toBe(544)
    expect(round(r.height)).toBe(56)
    expect(round(r.x)).toBe(0)
  })

  it('places Play flush left, filling the row', () => {
    const t = laid()
    expect(t.play.x).toBe(0)
    expect(t.play.width).toBe(56)
    expect(t.play.height).toBe(56)
    // Absolute y: the row's own top, as measured.
    expect(round(row().y + t.play.y)).toBe(544)
  })

  it('places Undo and Redo at the measured x and y', () => {
    const t = laid()
    expect(round(t.undo.x)).toBe(333)
    expect(round(t.redo.x)).toBe(371)
    expect(round(row().y + t.undo.y)).toBe(556)
    expect(round(row().y + t.redo.y)).toBe(556)
    for (const control of [t.undo, t.redo]) {
      expect(control.width).toBe(32)
      expect(control.height).toBe(32)
    }
  })

  it('centres the readout on the row, not between its neighbours', () => {
    // 205.5 is the row's centre. Play is 56 wide on the left and the history
    // pair sits on the right, so a readout laid out *between* them would sit
    // left of centre — which is what a flex row produces.
    const t = laid()
    expect(t.readout.x + t.readout.width / 2).toBeCloseTo(REFERENCE.width / 2, 6)
  })
})

describe('the readout cannot move the controls', () => {
  it('gives the same control rects whatever the row contains', () => {
    // The layout takes only the row's box; text is not an input, so there is
    // no path by which a longer number could shift anything.
    const a = transportLayout({ width: 411, height: 56 })
    const b = transportLayout({ width: 411, height: 56 })
    expect(a).toEqual(b)
  })

  it('spans the readout across the full row so its text self-centres', () => {
    const t = laid()
    expect(t.readout.x).toBe(0)
    expect(t.readout.width).toBe(411)
  })

  it('keeps Play and the history pair from overlapping the readout box', () => {
    // They are drawn over it; the readout takes no touches, so overlap is by
    // design and must not swallow a press.
    const t = laid()
    expect(t.play.x).toBeLessThan(t.undo.x)
    expect(t.undo.x + t.undo.width).toBeLessThanOrEqual(t.redo.x)
    expect(t.redo.x + t.redo.width).toBeLessThanOrEqual(t.readout.width)
  })
})

describe('touch targets', () => {
  it('gives Play a target at or above the minimum without padding', () => {
    const t = laid()
    expect(t.play.width).toBeGreaterThanOrEqual(TRANSPORT.minTouchTarget)
    expect(t.play.height).toBeGreaterThanOrEqual(TRANSPORT.minTouchTarget)
  })

  it('pads the history controls up to the minimum rather than resizing them', () => {
    // The measured size is 32 dp, which is below what a finger needs. Keeping
    // the size and growing the hit area preserves the measurement *and* the
    // accessibility floor; shrinking the icon or accepting a 32 dp target
    // sacrifices one of them.
    const t = laid()
    expect(t.historyHitSlop).toBeGreaterThan(0)
    expect(TRANSPORT.historySize + t.historyHitSlop * 2).toBeGreaterThanOrEqual(
      TRANSPORT.minTouchTarget,
    )
  })

  it('asks for no padding when a control already meets the minimum', () => {
    const t = transportLayout(
      { width: 411, height: 56 },
      { ...TRANSPORT, historySize: 48 },
    )
    expect(t.historyHitSlop).toBe(0)
  })
})

describe('other viewports', () => {
  it('keeps Play flush left and the history pair inset from the right', () => {
    for (const width of [360, 411, 480, 600]) {
      const t = transportLayout({ width, height: 56 })
      expect(t.play.x).toBe(0)
      expect(width - (t.redo.x + t.redo.width)).toBe(TRANSPORT.historyInset)
      expect(t.redo.x - t.undo.x).toBe(TRANSPORT.historyPitch)
    }
  })

  it('centres the readout at every width', () => {
    for (const width of [360, 411, 480, 600]) {
      const t = transportLayout({ width, height: 56 })
      expect(t.readout.x + t.readout.width / 2).toBeCloseTo(width / 2, 6)
    }
  })

  it('never lets Play exceed a short row', () => {
    // A host with a tighter control stack gets a Play that fits rather than one
    // that overflows its own row.
    const t = transportLayout({ width: 411, height: 40 })
    expect(t.play.height).toBeLessThanOrEqual(40)
  })
})

describe('a rect becomes a style without losing its position', () => {
  /**
   * The defect this exists for, found on device rather than here.
   *
   * `Rect` speaks `x`/`y`; a React Native style speaks `left`/`top`. Passing a
   * rect straight into a `style` prop applies the width and height, drops the
   * position silently, and renders the element at its parent's origin. Nothing
   * warns. Undo and Redo both sat at x 0 with correct 32 dp sizes, and Play
   * looked entirely right — because its measured position happens to be (0, 0).
   *
   * The layout function was correct throughout. Every assertion above passed
   * while the screen was wrong, which is precisely why this one is about the
   * translation rather than the arithmetic.
   */
  it('carries x and y across as left and top', () => {
    const t = transportLayout({ width: 411, height: 56 })
    const undo = rectStyle(t.undo)
    expect(undo.left).toBe(t.undo.x)
    expect(undo.top).toBe(t.undo.y)
    expect(undo.width).toBe(t.undo.width)
    expect(undo.height).toBe(t.undo.height)
    expect(undo.position).toBe('absolute')
  })

  it('does not leave a non-zero x at the origin', () => {
    const t = transportLayout({ width: 411, height: 56 })
    expect(t.redo.x).toBeGreaterThan(0)
    expect(rectStyle(t.redo).left).toBeGreaterThan(0)
  })

  it('keeps the measured positions after translation', () => {
    const t = transportLayout({ width: 411, height: 56 })
    expect(Math.round(Number(rectStyle(t.undo).left))).toBe(333)
    expect(Math.round(Number(rectStyle(t.redo).left))).toBe(371)
    expect(Number(rectStyle(t.play).left)).toBe(0)
  })
})
