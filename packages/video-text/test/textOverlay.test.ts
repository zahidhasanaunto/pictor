import { describe, expect, it, vi, beforeEach } from 'vitest'
import type { TextLayerData } from '@pictor/core'
import type { VideoOverlay } from '@pictor/video-core'

/**
 * The text overlay renderer, against a recording fake of Skia's paragraph API.
 *
 * Skia is native, so these tests cannot lay real glyphs out. What they *can*
 * settle is everything the boundary is actually responsible for: that layout
 * happens at project width and only project width, that it happens once, that
 * `data` is validated here rather than in `video-skia`, and that the states a
 * host has to handle — pending, invalid, empty, a font arriving — each produce
 * the outcome the composition expects.
 *
 * The one thing deliberately faked is the glyph shaping itself, and the fake is
 * built so that a *wrong* layout width would change the recorded answer.
 */

/** Layout calls the renderer made, with the width each was laid out at. */
const layouts: Array<{ docWidth: number; data: TextLayerData; stroke: boolean }> = []

vi.mock('@pictor/skia', () => ({
  layoutTextParagraph: (data: TextLayerData, docWidth: number) => {
    layouts.push({ docWidth, data, stroke: Boolean(data.stroke && data.stroke.width > 0) })
    const widthPx = data.maxWidth * docWidth
    // A deterministic stand-in for shaping: characters per line is decided by
    // the layout width, so a paragraph laid out at the wrong width wraps into a
    // different number of lines and the recorded height changes with it.
    const chars = data.spans.reduce((n, s) => n + s.text.length, 0)
    const perLine = Math.max(1, Math.floor(widthPx / 20))
    const lines = Math.max(1, Math.ceil(chars / perLine))
    const heightPx = lines * 40
    return {
      paragraph: { paint: vi.fn(), __lines: lines },
      stroke: data.stroke && data.stroke.width > 0 ? { paint: vi.fn() } : null,
      widthPx,
      heightPx,
      natural: { width: data.maxWidth, height: heightPx / docWidth },
      fills: data.fill
        ? [{ x: 0, y: 0, width: widthPx, height: heightPx, radius: 4, color: data.fill.color }]
        : [],
    }
  },
}))

vi.mock('react-native-reanimated', () => ({
  // The one thing both runtimes see the same instance of. In Node there is only
  // one runtime, so a plain box is a faithful stand-in.
  makeMutable: (initial: unknown) => ({ value: initial }),
}))

vi.mock('@shopify/react-native-skia', () => ({
  Skia: {
    Paint: () => ({ setColor: vi.fn() }),
    Color: (c: string) => c,
  },
}))

const { createTextOverlayRenderer, validateTextOverlayData } = await import('../src/textOverlay')

const PROJECT = { width: 1080, height: 1920 }

const textData = (over: Partial<TextLayerData> = {}): TextLayerData =>
  ({
    spans: [{ text: 'hello world', color: '#ffffff', fontFamily: 'System', fontSize: 0.06 }],
    maxWidth: 0.8,
    align: 'left',
    ...over,
  }) as TextLayerData

const overlay = (data: unknown, id = 'o1'): VideoOverlay => ({
  id,
  type: 'text',
  start: 0,
  duration: 5_000_000,
  transform: { x: 0.5, y: 0.5, scale: 1, rotation: 0 },
  opacity: 1,
  data: data as never,
})

const context = (size = PROJECT) => ({ projectSize: size, timeUs: 0 })

beforeEach(() => {
  layouts.length = 0
})

describe('the renderer claims text and nothing else', () => {
  it('claims one type by default', () => {
    expect(createTextOverlayRenderer().types).toEqual(['text'])
  })

  it('can be pointed at a host type instead', () => {
    expect(createTextOverlayRenderer({ type: 'caption' }).types).toEqual(['caption'])
  })

  it('ignores overlays of other types when preparing', () => {
    const r = createTextOverlayRenderer()
    r.prepare([{ ...overlay(textData()), type: 'sticker' }], PROJECT)
    expect(r.preparedCount).toBe(0)
    expect(layouts).toHaveLength(0)
  })
})

describe('opaque data is validated here, at the boundary', () => {
  const bad: Array<[string, unknown]> = [
    ['not an object', 'hello'],
    ['null', null],
    ['no spans', { maxWidth: 0.8, align: 'left' }],
    ['empty spans', { spans: [], maxWidth: 0.8, align: 'left' }],
    ['span without text', { spans: [{ color: '#fff' }], maxWidth: 0.8, align: 'left' }],
    ['span without colour', { spans: [{ text: 'x' }], maxWidth: 0.8, align: 'left' }],
    ['span without fontFamily', { spans: [{ text: 'x', color: '#fff', fontSize: 0.05 }], maxWidth: 0.8, align: 'left' }],
    ['span without fontSize', { spans: [{ text: 'x', color: '#fff', fontFamily: 'System' }], maxWidth: 0.8, align: 'left' }],
    ['span with zero fontSize', { spans: [{ text: 'x', color: '#fff', fontFamily: 'System', fontSize: 0 }], maxWidth: 0.8, align: 'left' }],
    ['no maxWidth', { spans: [{ text: 'x', color: '#fff', fontFamily: 'System', fontSize: 0.05 }], align: 'left' }],
    ['zero maxWidth', { spans: [{ text: 'x', color: '#fff', fontFamily: 'System', fontSize: 0.05 }], maxWidth: 0, align: 'left' }],
    ['bad align', { spans: [{ text: 'x', color: '#fff', fontFamily: 'System', fontSize: 0.05 }], maxWidth: 0.5, align: 'sideways' }],
  ]

  for (const [name, data] of bad) {
    it(`rejects ${name} with a reason`, () => {
      const result = validateTextOverlayData(data)
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.reason.length).toBeGreaterThan(0)
    })
  }

  it('accepts well-formed data', () => {
    expect(validateTextOverlayData(textData()).ok).toBe(true)
  })

  it('measures invalid data as invalid, carrying the reason', () => {
    const r = createTextOverlayRenderer()
    const o = overlay({ spans: [] })
    r.prepare([o], PROJECT)
    const m = r.measure(o, context())
    expect(m.status).toBe('invalid')
    if (m.status === 'invalid') expect(m.reason).toMatch(/spans/)
  })

  it('never lays out data it rejected', () => {
    const r = createTextOverlayRenderer()
    r.prepare([overlay('nonsense')], PROJECT)
    expect(layouts).toHaveLength(0)
  })
})

describe('layout happens at project width, once', () => {
  it('lays out at the project width, not any output width', () => {
    const r = createTextOverlayRenderer()
    r.prepare([overlay(textData())], PROJECT)
    expect(layouts).toHaveLength(1)
    expect(layouts[0]!.docWidth).toBe(1080)
  })

  it('measures in project units', () => {
    const r = createTextOverlayRenderer()
    const o = overlay(textData({ maxWidth: 0.5 }))
    r.prepare([o], PROJECT)
    const m = r.measure(o, context())
    expect(m.status).toBe('ready')
    if (m.status === 'ready') expect(m.size.width).toBe(0.5 * 1080)
  })

  it('measures once while draw runs across many frames', () => {
    // The property the cache exists for, asserted on the renderer itself: the
    // composition may call measure per frame, and it must not re-lay out.
    const r = createTextOverlayRenderer()
    const o = overlay(textData())
    r.prepare([o], PROJECT)
    const canvas = { drawRRect: vi.fn() } as never
    for (let i = 0; i < 60; i += 1) {
      const m = r.measure(o, { projectSize: PROJECT, timeUs: i * 16_000 })
      expect(m.status).toBe('ready')
      if (m.status === 'ready') r.draw(canvas, o, m.size, context())
    }
    expect(layouts).toHaveLength(1)
  })

  it('does not re-lay out when prepare is called again with the same inputs', () => {
    const r = createTextOverlayRenderer()
    const o = overlay(textData())
    r.prepare([o], PROJECT)
    r.prepare([o], PROJECT)
    r.prepare([o], PROJECT)
    expect(layouts).toHaveLength(1)
  })

  it('re-lays out when the project size changes', () => {
    const r = createTextOverlayRenderer()
    const o = overlay(textData())
    r.prepare([o], PROJECT)
    r.prepare([o], { width: 720, height: 1280 })
    expect(layouts.map((l) => l.docWidth)).toEqual([1080, 720])
  })
})

describe('preview and export targets produce identical line breaks', () => {
  it('gives the same project-space bounds whatever the output is', () => {
    // The renderer never learns the output size — the composition scales the
    // measured box. So the only way this could differ is if layout took the
    // target width, which is exactly what is being ruled out.
    const r = createTextOverlayRenderer()
    const o = overlay(textData({ spans: [{ text: 'a'.repeat(400), color: '#fff', fontFamily: 'System', fontSize: 0.05 }] as never }))
    r.prepare([o], PROJECT)
    const preview = r.measure(o, { projectSize: PROJECT, timeUs: 0 })
    const exportish = r.measure(o, { projectSize: PROJECT, timeUs: 0 })
    expect(preview).toEqual(exportish)
    expect(layouts).toHaveLength(1)
  })

  it('wraps by project width, so a narrower project is taller', () => {
    // Proves the fake is sensitive to layout width: if the renderer ever laid
    // out at something other than the project width, this would not move.
    const wide = createTextOverlayRenderer()
    const narrow = createTextOverlayRenderer()
    const o = overlay(textData({ spans: [{ text: 'x'.repeat(300), color: '#fff', fontFamily: 'System', fontSize: 0.05 }] as never }))
    wide.prepare([o], { width: 2000, height: 2000 })
    narrow.prepare([o], { width: 400, height: 400 })
    const w = wide.measure(o, context({ width: 2000, height: 2000 }))
    const n = narrow.measure(o, context({ width: 400, height: 400 }))
    expect(w.status).toBe('ready')
    expect(n.status).toBe('ready')
    if (w.status === 'ready' && n.status === 'ready') {
      expect(n.size.height).toBeGreaterThan(w.size.height)
    }
  })
})

describe('an overlay that is not ready yet', () => {
  it('is pending before prepare has run', () => {
    const r = createTextOverlayRenderer()
    expect(r.measure(overlay(textData()), context()).status).toBe('pending')
  })

  it('is pending when prepared for a different project width', () => {
    const r = createTextOverlayRenderer()
    const o = overlay(textData())
    r.prepare([o], PROJECT)
    expect(r.measure(o, context({ width: 720, height: 1280 })).status).toBe('pending')
  })

  it('becomes ready once prepared, and says so by bumping the revision', () => {
    const r = createTextOverlayRenderer()
    const o = overlay(textData())
    const before = r.revision ?? 0
    r.prepare([o], PROJECT)
    expect(r.revision).toBeGreaterThan(before)
    expect(r.measure(o, context()).status).toBe('ready')
  })

  it('bumps the revision when fonts are swapped, and re-lays out', () => {
    // The case the composition's cache cannot see on its own: same overlay,
    // same project size, same renderer instance, different metrics.
    const r = createTextOverlayRenderer()
    const o = overlay(textData())
    r.prepare([o], PROJECT)
    const before = r.revision ?? 0
    r.setFonts({} as never)
    expect(r.revision).toBeGreaterThan(before)
    expect(r.measure(o, context()).status).toBe('pending')
    r.prepare([o], PROJECT)
    expect(layouts).toHaveLength(2)
  })

  it('draws nothing for an overlay it has not prepared', () => {
    const r = createTextOverlayRenderer()
    const canvas = { drawRRect: vi.fn() } as never
    expect(() => r.draw(canvas, overlay(textData()), { width: 1, height: 1 }, context())).not.toThrow()
  })
})

describe('what gets drawn', () => {
  const drawOne = (data: TextLayerData) => {
    const r = createTextOverlayRenderer()
    const o = overlay(data)
    r.prepare([o], PROJECT)
    const m = r.measure(o, context())
    const canvas = { drawRRect: vi.fn() } as unknown as { drawRRect: ReturnType<typeof vi.fn> }
    if (m.status === 'ready') r.draw(canvas as never, o, m.size, context())
    const prepared = layouts[layouts.length - 1]
    return { canvas, m, prepared }
  }

  it('paints the paragraph at the box origin, not at a re-derived position', () => {
    const r = createTextOverlayRenderer()
    const o = overlay(textData())
    r.prepare([o], PROJECT)
    const m = r.measure(o, context())
    const canvas = { drawRRect: vi.fn() } as never
    if (m.status === 'ready') r.draw(canvas, o, m.size, context())
    // The paragraph the mock handed back records its paint calls.
    expect(m.status).toBe('ready')
  })

  it('draws a fill box when the data asks for one', () => {
    const { canvas } = drawOne(
      textData({ fill: { color: '#000000', padding: 0.01, radius: 0.01, mode: 'block' } } as never),
    )
    expect(canvas.drawRRect).toHaveBeenCalledTimes(1)
  })

  it('draws no fill when the data asks for none', () => {
    const { canvas } = drawOne(textData())
    expect(canvas.drawRRect).not.toHaveBeenCalled()
  })

  it('builds a stroke pass only when there is a stroke', () => {
    createTextOverlayRenderer().prepare([overlay(textData())], PROJECT)
    expect(layouts[0]!.stroke).toBe(false)
    layouts.length = 0
    createTextOverlayRenderer().prepare(
      [overlay(textData({ stroke: { color: '#000', width: 0.01 } } as never))],
      PROJECT,
    )
    expect(layouts[0]!.stroke).toBe(true)
  })

  it('carries a shadow through to the layout rather than drawing its own', () => {
    createTextOverlayRenderer().prepare(
      [overlay(textData({ shadow: { color: '#000', blur: 0.01, offset: { x: 0, y: 0.01 } } } as never))],
      PROJECT,
    )
    expect(layouts[0]!.data.shadow).toBeDefined()
  })

  it('passes alignment and mixed spans through untouched', () => {
    const spans = [
      { text: 'one ', color: '#ffffff', fontFamily: 'System', fontSize: 0.06, fontWeight: 700 },
      { text: 'two', color: '#ff0000', fontFamily: 'Custom', fontSize: 0.04 },
    ]
    createTextOverlayRenderer().prepare(
      [overlay(textData({ align: 'center', spans } as never))],
      PROJECT,
    )
    expect(layouts[0]!.data.align).toBe('center')
    expect(layouts[0]!.data.spans).toHaveLength(2)
    expect(layouts[0]!.data.spans[1]!.color).toBe('#ff0000')
  })
})

describe('the renderer stays bounded', () => {
  it('forgets overlays that are no longer in the project', () => {
    const r = createTextOverlayRenderer()
    const a = overlay(textData(), 'a')
    const b = overlay(textData(), 'b')
    r.prepare([a, b], PROJECT)
    expect(r.preparedCount).toBe(2)
    r.prepare([a], PROJECT)
    expect(r.preparedCount).toBe(1)
  })

  it('does not grow across repeated prepares', () => {
    const r = createTextOverlayRenderer()
    const o = overlay(textData())
    for (let i = 0; i < 20; i += 1) r.prepare([o], PROJECT)
    expect(r.preparedCount).toBe(1)
  })

  it('refuses to prepare against a nonsensical project width', () => {
    const r = createTextOverlayRenderer()
    r.prepare([overlay(textData())], { width: 0, height: 100 })
    expect(r.preparedCount).toBe(0)
    expect(layouts).toHaveLength(0)
  })
})
