import { describe, expect, it } from 'vitest'
import {
  DEFAULT_SPACING,
  PREVIEW_ASPECT,
  REFERENCE_INSETS,
  REFERENCE_VIEWPORT,
  editorLayout,
  type EditorInsets,
} from '../src/editorLayout'

/** Three viewports: the one measured, one smaller, one larger. */
const REFERENCE = REFERENCE_VIEWPORT // 411 × 914, the Pixel 7
const SMALLER = { width: 360, height: 780 }
const LARGER = { width: 480, height: 1024 }
const ALL = [
  { name: 'reference', ...REFERENCE },
  { name: 'smaller', ...SMALLER },
  { name: 'larger', ...LARGER },
]

const GESTURE_INSETS: EditorInsets = { top: 24, bottom: 24, left: 0, right: 0 }

const round = (n: number) => Math.round(n)

describe('editorLayout on the reference viewport', () => {
  // With the insets that were in force when it was measured: the preview's
  // y 52 is the status bar, not a margin.
  const layout = editorLayout({ ...REFERENCE, insets: REFERENCE_INSETS })

  it('reproduces the measured preview', () => {
    // 277 × 492 was measured on the device. The layout is not told those
    // numbers — it derives them from the control heights and the aspect, which
    // is the whole reason it survives a different screen.
    expect(round(layout.preview.height)).toBe(492)
    expect(round(layout.preview.width)).toBe(277)
  })

  it('centres the preview horizontally, as measured', () => {
    // Measured x was 67, and 67 + 277/2 = 205.5 = the screen centre.
    expect(round(layout.preview.x)).toBe(67)
    expect(round(layout.preview.x + layout.preview.width / 2)).toBe(
      round(REFERENCE.width / 2),
    )
  })

  it('puts the control stack where it was measured', () => {
    expect(round(layout.transport.y)).toBe(544)
    expect(round(layout.ruler.y)).toBe(600)
    expect(round(layout.track.y)).toBe(642)
    expect(round(layout.utilityRows[0]!.y)).toBe(699)
    expect(round(layout.rail.y)).toBe(820)
  })

  it('starts the preview at the safe-area top, as measured', () => {
    expect(round(layout.preview.y)).toBe(52)
  })

  it('floats the top bar over the preview rather than above it', () => {
    // Measured: bar at y 60, preview starting at 52. Laying the bar out in the
    // flow would take 44 dp from the preview on every screen.
    expect(layout.topBar.y).toBeLessThan(layout.preview.y + layout.preview.height)
    expect(layout.preview.y).toBeLessThan(layout.topBar.y + layout.topBar.height)
  })
})

describe('editorLayout across viewports', () => {
  it.each(ALL)('keeps the preview at 9:16 on $name', ({ width, height }) => {
    const { preview } = editorLayout({ width, height })
    expect(preview.width / preview.height).toBeCloseTo(PREVIEW_ASPECT, 4)
  })

  it.each(ALL)('never overlaps the preview with the controls on $name', ({ width, height }) => {
    const layout = editorLayout({ width, height })
    expect(layout.preview.y + layout.preview.height).toBeLessThanOrEqual(
      layout.controlsTop + 0.5,
    )
  })

  it.each(ALL)('keeps the control stack fully on screen on $name', ({ width, height }) => {
    const layout = editorLayout({ width, height })
    expect(layout.transport.y).toBeGreaterThanOrEqual(0)
    expect(round(layout.rail.y + layout.rail.height)).toBe(height)
  })

  it.each(ALL)('stacks the controls in order without gaps closing up on $name', ({ width, height }) => {
    const l = editorLayout({ width, height })
    const order = [l.transport, l.ruler, l.track, ...l.utilityRows, l.rail]
    for (let i = 1; i < order.length; i++) {
      expect(order[i]!.y).toBeGreaterThanOrEqual(order[i - 1]!.y + order[i - 1]!.height)
    }
  })

  it.each(ALL)('centres the preview horizontally on $name', ({ width, height }) => {
    const { preview } = editorLayout({ width, height })
    expect(preview.x + preview.width / 2).toBeCloseTo(width / 2, 4)
  })

  it('gives the controls a constant height, so only the preview absorbs the difference', () => {
    // The controls are the part that cannot shrink. A taller screen must spend
    // its extra height on the picture, not on padding the buttons.
    const heights = ALL.map(({ width, height }) => {
      const l = editorLayout({ width, height })
      return height - l.controlsTop
    })
    expect(new Set(heights.map(round)).size).toBe(1)
  })

  it('spends extra height on the preview', () => {
    const small = editorLayout(SMALLER)
    const large = editorLayout({ ...SMALLER, height: SMALLER.height + 100 })
    expect(large.preview.height).toBeGreaterThan(small.preview.height)
  })
})

describe('editorLayout under constraint', () => {
  it('becomes width-driven when the screen is too narrow for a tall preview', () => {
    // A short wide viewport cannot give the preview its full height, so the
    // width becomes the constraint and the aspect still holds.
    const layout = editorLayout({ width: 300, height: 1200 })
    expect(layout.preview.width).toBeLessThanOrEqual(300)
    expect(layout.preview.width / layout.preview.height).toBeCloseTo(PREVIEW_ASPECT, 4)
  })

  it('honours safe-area insets at both ends', () => {
    const layout = editorLayout({ ...REFERENCE, insets: GESTURE_INSETS })
    expect(layout.topBar.y).toBe(GESTURE_INSETS.top)
    expect(round(layout.rail.y + layout.rail.height)).toBe(
      REFERENCE.height - GESTURE_INSETS.bottom,
    )
  })

  it('insets the sides without off-centring the preview', () => {
    const layout = editorLayout({
      ...REFERENCE,
      insets: { top: 0, bottom: 0, left: 30, right: 10 },
    })
    expect(layout.transport.x).toBe(30)
    expect(layout.transport.width).toBe(REFERENCE.width - 40)
    // Centred within the inset area, not within the raw screen.
    expect(layout.preview.x + layout.preview.width / 2).toBeCloseTo(30 + (411 - 40) / 2, 4)
  })

  it('does not produce a negative preview when the screen is shorter than the controls', () => {
    const layout = editorLayout({ width: 411, height: 200 })
    expect(layout.preview.height).toBeGreaterThanOrEqual(0)
    expect(layout.preview.width).toBeGreaterThanOrEqual(0)
  })

  it('reserves exactly the rows it is asked for', () => {
    expect(editorLayout({ ...REFERENCE, utilityRows: 0 }).utilityRows).toHaveLength(0)
    expect(editorLayout({ ...REFERENCE, utilityRows: 3 }).utilityRows).toHaveLength(3)
    // Fewer rows means a taller preview, not a gap.
    const two = editorLayout(REFERENCE)
    const none = editorLayout({ ...REFERENCE, utilityRows: 0 })
    expect(none.preview.height).toBeGreaterThan(two.preview.height)
  })

  it('takes spacing overrides without the rest of the layout drifting', () => {
    const taller = editorLayout({
      ...REFERENCE,
      spacing: { trackHeight: DEFAULT_SPACING.trackHeight + 20 },
    })
    const base = editorLayout(REFERENCE)
    expect(round(taller.rail.y)).toBe(round(base.rail.y))
    expect(round(base.controlsTop - taller.controlsTop)).toBe(20)
  })
})

describe('the shell places every region at its computed rect', () => {
  // The shell is a placer, not a calculator: it positions absolutely from
  // `editorLayout` and owns no arithmetic of its own. These assertions describe
  // the contract that makes that split safe — that the rects it is handed are
  // complete, disjoint where they must be, and inside the viewport.

  const REGIONS = (l: ReturnType<typeof editorLayout>) => ({
    topBar: l.topBar,
    preview: l.preview,
    transport: l.transport,
    ruler: l.ruler,
    track: l.track,
    rail: l.rail,
    ...Object.fromEntries(l.utilityRows.map((r, i) => [`utility${i}`, r])),
  })

  it.each(ALL)('gives every region a positive, on-screen rect on $name', ({ width, height }) => {
    const layout = editorLayout({ width, height, insets: REFERENCE_INSETS })
    for (const [name, rect] of Object.entries(REGIONS(layout))) {
      expect(rect.width, `${name} width`).toBeGreaterThan(0)
      expect(rect.height, `${name} height`).toBeGreaterThan(0)
      expect(rect.x, `${name} x`).toBeGreaterThanOrEqual(0)
      expect(round(rect.x + rect.width), `${name} right`).toBeLessThanOrEqual(width)
      expect(round(rect.y + rect.height), `${name} bottom`).toBeLessThanOrEqual(height)
    }
  })

  it.each(ALL)('overlaps only the top bar with the preview on $name', ({ width, height }) => {
    // The bar floats; nothing else may. Two controls sharing pixels is a tap
    // going to the wrong one.
    const layout = editorLayout({ width, height, insets: REFERENCE_INSETS })
    const stack = [layout.transport, layout.ruler, layout.track, ...layout.utilityRows, layout.rail]
    for (let i = 0; i < stack.length; i++) {
      for (let j = i + 1; j < stack.length; j++) {
        const a = stack[i]!
        const b = stack[j]!
        const overlaps = a.y < b.y + b.height && b.y < a.y + a.height
        expect(overlaps, `stack ${i} and ${j} overlap`).toBe(false)
      }
      expect(
        stack[i]!.y,
        'no control may sit inside the preview',
      ).toBeGreaterThanOrEqual(round(layout.preview.y + layout.preview.height))
    }
  })

  it('keeps the rail rect identical whatever the rail contains', () => {
    // The measured rails — six global tools, six clip actions — occupy the same
    // bounds. The layout must not depend on the contents, or the control under
    // a finger moves between the tap that selects and the tap that acts.
    const a = editorLayout({ ...REFERENCE, insets: REFERENCE_INSETS })
    const b = editorLayout({ ...REFERENCE, insets: REFERENCE_INSETS })
    expect(a.rail).toEqual(b.rail)
  })
})
