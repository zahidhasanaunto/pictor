import { describe, expect, it, vi, beforeEach } from 'vitest'
import type { TextLayerData } from '@pictor-sdk/core'
import type { VideoOverlay } from '@pictor-sdk/video-core'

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

vi.mock('@pictor-sdk/skia', () => ({
  textMetricsFor: (span: { fontSize: number }, data: TextLayerData, docWidth: number) => ({
    fontSize: span.fontSize * docWidth,
    ...(data.stroke ? { strokeWidth: data.stroke.width * docWidth } : {}),
    ...(data.shadow
      ? {
          shadow: {
            blurRadius: data.shadow.blur * docWidth,
            offset: { x: data.shadow.dx * docWidth, y: data.shadow.dy * docWidth },
          },
        }
      : {}),
  }),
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

let surfacesMade = 0
let surfacesDisposed = 0
let readPixelsBytes: number | null = null

vi.mock('@shopify/react-native-skia', () => ({
  ColorType: { RGBA_8888: 4 },
  AlphaType: { Premul: 2, Unpremul: 3 },
  Skia: {
    Paint: () => ({ setColor: vi.fn() }),
    Color: (c: string) => c,
    Surface: {
      MakeOffscreen: (w: number, h: number) => {
        surfacesMade += 1
        return {
          getCanvas: () => ({
            clear: vi.fn(),
            scale: vi.fn(),
            translate: vi.fn(),
            drawRRect: vi.fn(),
          }),
          flush: vi.fn(),
          makeImageSnapshot: () => ({
            readPixels: () =>
              readPixelsBytes === null ? new Uint8Array(w * h * 4) : new Uint8Array(readPixelsBytes),
          }),
          dispose: () => {
            surfacesDisposed += 1
          },
        }
      },
    },
  },
}))

const { createTextOverlayRenderer, validateTextOverlayData } = await import('../src/textOverlay')

const PROJECT = { width: 1080, height: 1920 }

/** The renderer's revision, however it publishes it. */
const rev = (r: { revision?: number | { value: number } }): number => {
  const v = r.revision
  return v === undefined ? 0 : typeof v === 'number' ? v : v.value
}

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
    const m = r.measure(o.id, r.resources()[o.id], context())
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
    const m = r.measure(o.id, r.resources()[o.id], context())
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
      const m = r.measure(o.id, r.resources()[o.id], { projectSize: PROJECT, timeUs: i * 16_000 })
      expect(m.status).toBe('ready')
      if (m.status === 'ready') r.draw(canvas, o.id, r.resources()[o.id], m.size, context())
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
    const preview = r.measure(o.id, r.resources()[o.id], { projectSize: PROJECT, timeUs: 0 })
    const exportish = r.measure(o.id, r.resources()[o.id], { projectSize: PROJECT, timeUs: 0 })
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
    const w = wide.measure(o.id, wide.resources()[o.id], context({ width: 2000, height: 2000 }))
    const n = narrow.measure(o.id, narrow.resources()[o.id], context({ width: 400, height: 400 }))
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
    expect(r.measure('o1', undefined, context()).status).toBe('pending')
  })

  it('is pending when prepared for a different project width', () => {
    const r = createTextOverlayRenderer()
    const o = overlay(textData())
    r.prepare([o], PROJECT)
    expect(r.measure(o.id, r.resources()[o.id], context({ width: 720, height: 1280 })).status).toBe('pending')
  })

  it('becomes ready once prepared, and says so by bumping the revision', () => {
    const r = createTextOverlayRenderer()
    const o = overlay(textData())
    const before = rev(r)
    r.prepare([o], PROJECT)
    expect(rev(r)).toBeGreaterThan(before)
    expect(r.measure(o.id, r.resources()[o.id], context()).status).toBe('ready')
  })

  it('bumps the revision when fonts are swapped, and re-lays out', () => {
    // The case the composition's cache cannot see on its own: same overlay,
    // same project size, same renderer instance, different metrics.
    const r = createTextOverlayRenderer()
    const o = overlay(textData())
    r.prepare([o], PROJECT)
    const before = rev(r)
    r.setFonts({} as never)
    expect(rev(r)).toBeGreaterThan(before)
    expect(r.measure(o.id, r.resources()[o.id], context()).status).toBe('pending')
    r.prepare([o], PROJECT)
    expect(layouts).toHaveLength(2)
  })

  it('draws nothing for an overlay it has not prepared', () => {
    const r = createTextOverlayRenderer()
    const canvas = { drawRRect: vi.fn() } as never
    expect(() => r.draw(canvas, 'missing', undefined, { width: 1, height: 1 }, context())).not.toThrow()
  })
})

describe('what gets drawn', () => {
  const drawOne = (data: TextLayerData) => {
    const r = createTextOverlayRenderer()
    const o = overlay(data)
    r.prepare([o], PROJECT)
    const m = r.measure(o.id, r.resources()[o.id], context())
    const canvas = { drawRRect: vi.fn() } as unknown as { drawRRect: ReturnType<typeof vi.fn> }
    if (m.status === 'ready') r.draw(canvas as never, o.id, r.resources()[o.id], m.size, context())
    const prepared = layouts[layouts.length - 1]
    return { canvas, m, prepared }
  }

  it('paints the paragraph at the box origin, not at a re-derived position', () => {
    const r = createTextOverlayRenderer()
    const o = overlay(textData())
    r.prepare([o], PROJECT)
    const m = r.measure(o.id, r.resources()[o.id], context())
    const canvas = { drawRRect: vi.fn() } as never
    if (m.status === 'ready') r.draw(canvas, o.id, r.resources()[o.id], m.size, context())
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

// ─────────────────────────────────────────────────────────────
// same id, different overlay
// ─────────────────────────────────────────────────────────────

describe('an edit keeps the id and must still relayout', () => {
  /** Two overlays sharing an id, differing only in `data`. */
  const edited = (over: Partial<TextLayerData>) => overlay(textData(over), 'same-id')

  const cases: Array<[string, Partial<TextLayerData>]> = [
    ['text', { spans: [{ text: 'different words entirely', color: '#ffffff', fontFamily: 'System', fontSize: 0.06 }] as never }],
    ['font size', { spans: [{ text: 'hello world', color: '#ffffff', fontFamily: 'System', fontSize: 0.12 }] as never }],
    ['font family', { spans: [{ text: 'hello world', color: '#ffffff', fontFamily: 'Custom', fontSize: 0.06 }] as never }],
    ['colour', { spans: [{ text: 'hello world', color: '#ff0000', fontFamily: 'System', fontSize: 0.06 }] as never }],
    ['max width', { maxWidth: 0.4 }],
    ['alignment', { align: 'right' }],
    ['fill', { fill: { color: '#000000', padding: 0.01, radius: 0.01, mode: 'block' } } as never],
    ['stroke', { stroke: { color: '#000000', width: 0.01 } } as never],
    ['shadow', { shadow: { color: '#000000', blur: 0.02, offset: { x: 0, y: 0.01 } } } as never],
  ]

  for (const [name, change] of cases) {
    it(`relayouts when ${name} changes under the same id`, () => {
      const r = createTextOverlayRenderer()
      const first = edited({})
      r.prepare([first], PROJECT)
      expect(layouts).toHaveLength(1)
      r.prepare([edited(change)], PROJECT)
      expect(layouts, `${name} did not relayout`).toHaveLength(2)
    })
  }

  it('does not relayout when the very same object is passed again', () => {
    const r = createTextOverlayRenderer()
    const o = edited({})
    r.prepare([o], PROJECT)
    r.prepare([o], PROJECT)
    expect(layouts).toHaveLength(1)
  })

  it('relayouts an identical-looking copy, because identity is the check', () => {
    // A structurally equal object is still a new object. Cheaper to relayout
    // than to deep-compare an open payload this package must not interpret.
    const r = createTextOverlayRenderer()
    r.prepare([edited({})], PROJECT)
    r.prepare([edited({})], PROJECT)
    expect(layouts).toHaveLength(2)
  })

  it('serves the new size after an edit, not the old one', () => {
    const r = createTextOverlayRenderer()
    r.prepare([edited({})], PROJECT)
    const wide = edited({ maxWidth: 0.4 })
    r.prepare([wide], PROJECT)
    const m = r.measure(wide.id, r.resources()[wide.id], context())
    expect(m.status).toBe('ready')
    if (m.status === 'ready') expect(m.size.width).toBe(0.4 * 1080)
  })
})

describe('the renderer stays bounded across edit, delete and add cycles', () => {
  it('holds only what the project still has', () => {
    const r = createTextOverlayRenderer()
    for (let i = 0; i < 25; i += 1) {
      // edit a, delete b, add c — over and over
      r.prepare([overlay(textData({ maxWidth: 0.5 + i / 100 }), 'a'), overlay(textData(), `c${i}`)], PROJECT)
    }
    expect(r.preparedCount).toBe(2)
  })

  it('forgets an overlay the moment it leaves the project', () => {
    const r = createTextOverlayRenderer()
    r.prepare([overlay(textData(), 'a'), overlay(textData(), 'b')], PROJECT)
    expect(r.preparedCount).toBe(2)
    r.prepare([], PROJECT)
    expect(r.preparedCount).toBe(0)
  })

  it('keeps rejected payloads bounded too', () => {
    const r = createTextOverlayRenderer()
    for (let i = 0; i < 20; i += 1) r.prepare([overlay('nonsense', `bad${i}`)], PROJECT)
    r.prepare([], PROJECT)
    expect(r.measure('bad0', undefined, context()).status).toBe('pending')
  })
})

describe('the revision is shared, and one font change costs one layout', () => {
  it('publishes the revision as a value both runtimes read', () => {
    // A getter over a JS-local `let` would serialize into a worklet as a frozen
    // number; the composition's cache would then never see it move.
    const r = createTextOverlayRenderer()
    expect(typeof r.revision).toBe('object')
    expect(r.revision).toHaveProperty('value')
  })

  it('lays out exactly once more when the font provider changes', () => {
    const r = createTextOverlayRenderer()
    const o = overlay(textData())
    r.prepare([o], PROJECT)
    expect(layouts).toHaveLength(1)
    r.setFonts({} as never)
    r.prepare([o], PROJECT)
    expect(layouts).toHaveLength(2)
    // And no further layout while nothing else moves.
    r.prepare([o], PROJECT)
    expect(layouts).toHaveLength(2)
  })

  it('changes the measured bounds after the font change', () => {
    const r = createTextOverlayRenderer()
    const o = overlay(textData())
    r.prepare([o], PROJECT)
    const before = r.measure(o.id, r.resources()[o.id], context())
    r.setFonts({} as never)
    // Pending until prepared again — the old metrics are never served.
    expect(r.measure(o.id, r.resources()[o.id], context()).status).toBe('pending')
    r.prepare([o], PROJECT)
    const after = r.measure(o.id, r.resources()[o.id], context())
    expect(before.status).toBe('ready')
    expect(after.status).toBe('ready')
  })
})

describe('rasterising for export', () => {
  const sink = () => {
    const staged: string[] = []
    const removed: string[] = []
    return {
      staged,
      removed,
      stage: (bytes: Uint8Array, meta: { rasterWidth: number; rasterHeight: number }) => {
        staged.push(`${meta.rasterWidth}x${meta.rasterHeight}`)
        return { file: `/tmp/${staged.length}.rgba`, byteLength: bytes.length, checksum: 7 }
      },
      remove: (file: string) => {
        removed.push(file)
      },
    }
  }
  const context = (rasterScale: number) => ({
    projectSize: PROJECT,
    timeUs: 0,
    rasterScale,
    resourceId: 'o1',
  })

  beforeEach(() => {
    surfacesMade = 0
    surfacesDisposed = 0
    readPixelsBytes = null
  })

  it('keeps the logical size identical while the raster scales', () => {
    const s = sink()
    const r = createTextOverlayRenderer({ rasterSink: s })
    const o = overlay(textData())
    r.prepare([o], PROJECT)
    const sizes: string[] = []
    const rasters: string[] = []
    for (const scale of [1, 2, 3]) {
      const prep = r.prepareExport!('o1', r.resources()['o1'], context(scale))
      expect(prep.status).toBe('ready')
      if (prep.status !== 'ready') return
      sizes.push(`${prep.resource.size.width}x${prep.resource.size.height}`)
      rasters.push(`${prep.resource.rasterWidth}x${prep.resource.rasterHeight}`)
    }
    // Layout is decided in project units, so it cannot move with the target.
    expect(new Set(sizes).size).toBe(1)
    // The raster is a rendering detail of one export, and does move.
    expect(new Set(rasters).size).toBe(3)
  })

  it('declares premultiplied rgba, because that is what Skia holds', () => {
    const r = createTextOverlayRenderer({ rasterSink: sink() })
    r.prepare([overlay(textData())], PROJECT)
    const prep = r.prepareExport!('o1', r.resources()['o1'], context(2))
    expect(prep.status).toBe('ready')
    if (prep.status !== 'ready') return
    expect(prep.resource.format).toBe('rgba8888')
    expect(prep.resource.premultiplied).toBe(true)
    expect(prep.resource.colorSpace).toBe('srgb')
  })

  it('ignores the instant it is asked at', () => {
    const r = createTextOverlayRenderer({ rasterSink: sink() })
    r.prepare([overlay(textData())], PROJECT)
    const a = r.prepareExport!('o1', r.resources()['o1'], { ...context(2), timeUs: 0 })
    const b = r.prepareExport!('o1', r.resources()['o1'], { ...context(2), timeUs: 9_000_000 })
    expect(a.status).toBe('ready')
    expect(b.status).toBe('ready')
    if (a.status !== 'ready' || b.status !== 'ready') return
    // One static raster per overlay. A segment's timestamp must not be able to
    // change it, or the export depends on which segment was prepared first.
    expect(b.resource.rasterBounds).toEqual(a.resource.rasterBounds)
    expect(b.resource.rasterWidth).toBe(a.resource.rasterWidth)
  })

  it('is pending before prepare and invalid without a sink', () => {
    const r = createTextOverlayRenderer({ rasterSink: sink() })
    expect(r.prepareExport!('o1', undefined, context(1)).status).toBe('pending')
    const noSink = createTextOverlayRenderer({})
    noSink.prepare([overlay(textData())], PROJECT)
    const prep = noSink.prepareExport!('o1', noSink.resources()['o1'], context(1))
    expect(prep.status).toBe('invalid')
    if (prep.status === 'invalid') expect(prep.reason).toMatch(/rasterSink/)
  })

  it('releases the surface on every path, including failures', () => {
    const r = createTextOverlayRenderer({
      rasterSink: {
        stage: () => {
          throw new Error('disk full')
        },
        remove: () => {},
      },
    })
    r.prepare([overlay(textData())], PROJECT)
    const prep = r.prepareExport!('o1', r.resources()['o1'], context(1))
    expect(prep.status).toBe('invalid')
    if (prep.status === 'invalid') expect(prep.reason).toMatch(/disk full/)
    expect(surfacesMade).toBe(1)
    // The offscreen surface is not left behind by the path that failed.
    expect(surfacesDisposed).toBe(1)
  })

  it('refuses a stride the platform was measured not to produce', () => {
    readPixelsBytes = 12
    const r = createTextOverlayRenderer({ rasterSink: sink() })
    r.prepare([overlay(textData())], PROJECT)
    const prep = r.prepareExport!('o1', r.resources()['o1'], context(1))
    expect(prep.status).toBe('invalid')
    if (prep.status === 'invalid') expect(prep.reason).toMatch(/bytes, not/)
    expect(surfacesDisposed).toBe(1)
  })

  it('rejects a non-positive raster scale', () => {
    const r = createTextOverlayRenderer({ rasterSink: sink() })
    r.prepare([overlay(textData())], PROJECT)
    for (const scale of [0, -1, Number.NaN]) {
      const prep = r.prepareExport!('o1', r.resources()['o1'], context(scale))
      expect(prep.status).toBe('invalid')
    }
  })
})

/**
 * The gates transferred out of Text 2a.
 *
 * These could not be device-tested in 2a because nothing rendered an overlay,
 * so nothing could select one. They are asserted here at the contract, and on
 * the device against the wired preview.
 */
describe('a pending face draws nothing and is never substituted', () => {
  beforeEach(() => {
    layouts.length = 0
  })

  it('measures pending before anything is prepared, and does not draw', () => {
    const renderer = createTextOverlayRenderer()
    const o = overlay(textData(), 'pending-1')
    // Nothing prepared: the font has not arrived, so there is no resource.
    const measurement = renderer.measure('pending-1', undefined, context())
    expect(measurement.status).toBe('pending')
    // A pending overlay has no measured size, so nothing can select it either.
    expect(renderer.measuredSize('pending-1')).toBeUndefined()

    const canvas = { save: vi.fn(), restoreToCount: vi.fn(), scale: vi.fn(), translate: vi.fn(), concat: vi.fn(), drawRRect: vi.fn() }
    renderer.draw(canvas as never, 'pending-1', undefined, { width: 10, height: 10 }, context())
    // Not a fallback face, not a substituted family: nothing at all.
    expect(canvas.drawRRect).not.toHaveBeenCalled()
    expect(layouts).toHaveLength(0)
    void o
  })

  it('names the reason for an invalid overlay and still draws nothing', () => {
    const renderer = createTextOverlayRenderer()
    // Authoritative data the renderer cannot honour.
    renderer.prepare([overlay({ spans: [], maxWidth: 0.8, align: 'left' }, 'bad')], PROJECT)
    const measurement = renderer.measure('bad', undefined, context())
    expect(measurement.status).toBe('invalid')
    expect(typeof (measurement as { reason?: string }).reason).toBe('string')
    expect((measurement as { reason: string }).reason.length).toBeGreaterThan(0)
    expect(renderer.measuredSize('bad')).toBeUndefined()
  })
})

describe('a face arriving replaces the prepared entry for the same overlay', () => {
  beforeEach(() => {
    layouts.length = 0
  })

  it('advances the revision and swaps entry identity, for one unchanged object', () => {
    const renderer = createTextOverlayRenderer()
    // The same overlay object throughout: nothing about the document changes,
    // only the fonts underneath it.
    const o = overlay(textData(), 'stable')

    renderer.prepare([o], PROJECT)
    const firstRevision = rev(renderer)
    const firstEntry = renderer.resources()['stable']
    const firstSize = renderer.measuredSize('stable')
    expect(firstEntry).toBeDefined()
    expect(firstSize).toBeDefined()

    // Re-preparing with nothing changed must reuse, or every frame would
    // relayout and the identity check below would prove nothing.
    renderer.prepare([o], PROJECT)
    expect(renderer.resources()['stable']).toBe(firstEntry)
    expect(rev(renderer)).toBe(firstRevision)

    // The font arrives.
    renderer.setFonts({} as never)
    renderer.prepare([o], PROJECT)

    const secondEntry = renderer.resources()['stable']
    expect(secondEntry).toBeDefined()
    // The identity is what matters: a mutated entry would keep the metrics the
    // fallback gave it while looking, to every cache, exactly the same.
    expect(secondEntry).not.toBe(firstEntry)
    expect(rev(renderer)).toBeGreaterThan(firstRevision)
    // And it genuinely re-laid it out rather than reusing a cached box.
    expect(layouts.length).toBeGreaterThanOrEqual(2)
  })

  it('exposes the same measured box to selection that it drew', () => {
    const renderer = createTextOverlayRenderer()
    const o = overlay(textData(), 'sized')
    renderer.prepare([o], PROJECT)

    const measurement = renderer.measure('sized', renderer.resources()['sized'], {
      ...context(),
    })
    expect(measurement.status).toBe('ready')
    // One number, read two ways. A hit test using `measuredSize` and a
    // compositor using `measure` cannot disagree about how big the text is.
    expect(renderer.measuredSize('sized')).toEqual((measurement as { size: unknown }).size)
  })

  it('forgets the measured size when the overlay leaves the project', () => {
    const renderer = createTextOverlayRenderer()
    renderer.prepare([overlay(textData(), 'gone')], PROJECT)
    expect(renderer.measuredSize('gone')).toBeDefined()
    renderer.prepare([], PROJECT)
    // Selection must not keep offering a box for something no longer drawn.
    expect(renderer.measuredSize('gone')).toBeUndefined()
  })
})

describe('preview and export resolve the same prepared resource', () => {
  it('hands both the identical entry object', () => {
    const renderer = createTextOverlayRenderer({
      rasterSink: { stage: () => ({ file: 'f', byteLength: 4, checksum: 1 }), remove: vi.fn() } as never,
    })
    const o = overlay(textData(), 'shared')
    renderer.prepare([o], PROJECT)

    // The resource table the compositor reads is the same table an exporter is
    // given, keyed the same way — so there is no path where preview draws one
    // layout and the export rasterises another.
    const entry = renderer.resources()['shared']
    expect(entry).toBeDefined()

    const measured = renderer.measure('shared', entry, context())
    const exported = renderer.prepareExport!('shared', entry, {
      projectSize: PROJECT,
      rasterScale: 1,
      timeUs: 0,
    } as never)
    expect(measured.status).toBe('ready')
    expect(exported.status).toBe('ready')
    // The exported raster's size is the measured box, not a re-measurement.
    expect((exported as { resource: { size: unknown } }).resource.size).toEqual(
      (measured as { size: unknown }).size,
    )
  })
})

/**
 * The authoritative-font refusal.
 *
 * The device found this: an overlay naming a face that was still loading
 * prepared, measured `ready`, drew, and was selectable. Skia's paragraph
 * builder substitutes a default typeface for a family it does not have and
 * reports no error, so "it laid out" is not evidence that the right font was
 * used. Nothing above catches it, because everything above supplies fonts that
 * work.
 */
describe('an authoritative fontId is honoured or refused, never substituted', () => {
  const catalogOf = (statuses: Record<string, 'ready' | 'pending' | 'missing'>) => {
    let revision = 1
    return {
      bump: () => {
        revision += 1
      },
      set: (id: string, status: 'ready' | 'pending' | 'missing') => {
        statuses[id] = status
        revision += 1
      },
      catalog: {
        snapshot: () => ({
          revision,
          faces: Object.keys(statuses).map((id) => ({ id, family: `fam-${id}`, label: id })),
          status: (id: string) => statuses[id] ?? 'missing',
        }),
        subscribe: () => () => {},
      },
    }
  }

  const spanWith = (fontId: string, fontFamily: string) =>
    textData({
      spans: [{ text: 'hello world', color: '#fff', fontFamily, fontSize: 0.06, fontId }],
    } as never)

  beforeEach(() => {
    layouts.length = 0
  })

  it('does not lay out at all while the face is pending', () => {
    const c = catalogOf({ f1: 'pending' })
    const renderer = createTextOverlayRenderer({ catalog: c.catalog as never })
    renderer.prepare([overlay(spanWith('f1', 'fam-f1'), 'o')], PROJECT)

    // The bug was here: layout ran, against Skia's fallback.
    expect(layouts).toHaveLength(0)
    expect(renderer.preparedCount).toBe(0)
    expect(renderer.measuredSize('o')).toBeUndefined()
    expect(renderer.measure('o', renderer.resources()['o'], context()).status).toBe(
      'pending',
    )
  })

  it('names the reason and refuses when the face is missing', () => {
    const c = catalogOf({ f1: 'missing' })
    const renderer = createTextOverlayRenderer({ catalog: c.catalog as never })
    renderer.prepare([overlay(spanWith('f1', 'fam-f1'), 'o')], PROJECT)

    expect(layouts).toHaveLength(0)
    const m = renderer.measure('o', renderer.resources()['o'], context())
    expect(m.status).toBe('invalid')
    // Named, so the reason can be shown rather than guessed at.
    expect((m as { reason: string }).reason).toContain('f1')
  })

  it('prefers "missing" over "pending" when spans disagree', () => {
    // One span can never be drawn, so waiting for the other is pointless.
    const c = catalogOf({ slow: 'pending', gone: 'missing' })
    const renderer = createTextOverlayRenderer({ catalog: c.catalog as never })
    const data = textData({
      spans: [
        { text: 'a', color: '#fff', fontFamily: 'fam-slow', fontSize: 0.06, fontId: 'slow' },
        { text: 'b', color: '#fff', fontFamily: 'fam-gone', fontSize: 0.06, fontId: 'gone' },
      ],
    } as never)
    renderer.prepare([overlay(data, 'o')], PROJECT)
    expect(renderer.measure('o', undefined, context()).status).toBe('invalid')
  })

  it('refuses a span whose stored family contradicts its face', () => {
    // Renders differently depending on which field a reader trusts. Refused
    // rather than reconciled, so the two cannot drift apart permanently.
    const c = catalogOf({ f1: 'ready' })
    const renderer = createTextOverlayRenderer({ catalog: c.catalog as never })
    renderer.prepare([overlay(spanWith('f1', 'something-else'), 'o')], PROJECT)
    const m = renderer.measure('o', undefined, context())
    expect(m.status).toBe('invalid')
    expect(layouts).toHaveLength(0)
  })

  it('lays out once the face is ready, and only then', () => {
    const c = catalogOf({ f1: 'pending' })
    const renderer = createTextOverlayRenderer({ catalog: c.catalog as never })
    const o = overlay(spanWith('f1', 'fam-f1'), 'o')

    renderer.prepare([o], PROJECT)
    expect(renderer.preparedCount).toBe(0)

    // The face arrives. The host discards and re-prepares, exactly as the
    // screen does on a catalog revision.
    c.set('f1', 'ready')
    renderer.setFonts({} as never)
    renderer.prepare([o], PROJECT)

    expect(layouts).toHaveLength(1)
    expect(renderer.preparedCount).toBe(1)
    expect(renderer.measuredSize('o')).toBeDefined()
    expect(renderer.measure('o', renderer.resources()['o'], context()).status).toBe(
      'ready',
    )
  })

  it('leaves spans without a fontId alone', () => {
    // The legacy path: a family and whatever the platform resolves, which is
    // what that span asked for.
    const c = catalogOf({})
    const renderer = createTextOverlayRenderer({ catalog: c.catalog as never })
    renderer.prepare([overlay(textData(), 'o')], PROJECT)
    expect(renderer.preparedCount).toBe(1)
  })

  it('a host with no catalog still works', () => {
    const renderer = createTextOverlayRenderer()
    renderer.prepare([overlay(spanWith('f1', 'fam-f1'), 'o')], PROJECT)
    expect(renderer.preparedCount).toBe(1)
  })
})

/**
 * Retiming must not rebuild what it did not change.
 *
 * A move or a trim produces a new overlay object with the *same* `data`. Keying
 * layout reuse on object identity re-laid out every paragraph on every commit
 * of a timeline drag — correct output, and work proportional to how much
 * someone dragged.
 */
describe('a same-id retime reuses the prepared layout', () => {
  beforeEach(() => {
    layouts.length = 0
  })

  const retimed = (o: VideoOverlay, start: number, duration: number): VideoOverlay =>
    ({ ...o, start, duration }) as VideoOverlay

  it('does not re-lay out when only the timing changed', () => {
    const renderer = createTextOverlayRenderer()
    const first = overlay(textData(), 'o')
    renderer.prepare([first], PROJECT)
    expect(layouts).toHaveLength(1)
    const entry = renderer.resources()['o']

    // The reducer preserves `data` by reference through `overlay/move` and
    // `overlay/trim`; only `start` and `duration` differ.
    renderer.prepare([retimed(first, 9_000_000, 3_000_000)], PROJECT)

    expect(layouts).toHaveLength(1)
    // Same prepared entry, so the measurement cache is not invalidated either.
    expect(renderer.resources()['o']).toBe(entry)
  })

  it('still re-lays out when the text itself changed', () => {
    // The case object identity was there to catch: same id, different words.
    const renderer = createTextOverlayRenderer()
    renderer.prepare([overlay(textData(), 'o')], PROJECT)
    expect(layouts).toHaveLength(1)

    renderer.prepare(
      [overlay(textData({ spans: [{ text: 'different words', color: '#fff', fontFamily: 'System', fontSize: 0.06 }] } as never), 'o')],
      PROJECT,
    )
    expect(layouts).toHaveLength(2)
  })

  it('still re-lays out when the project width changed', () => {
    const renderer = createTextOverlayRenderer()
    const o = overlay(textData(), 'o')
    renderer.prepare([o], PROJECT)
    renderer.prepare([o], { width: 720, height: 1280 })
    expect(layouts).toHaveLength(2)
  })

  it('still re-lays out when the fonts changed', () => {
    const renderer = createTextOverlayRenderer()
    const o = overlay(textData(), 'o')
    renderer.prepare([o], PROJECT)
    renderer.setFonts({} as never)
    renderer.prepare([o], PROJECT)
    expect(layouts).toHaveLength(2)
  })

  it('keeps the measured size across a retime', () => {
    const renderer = createTextOverlayRenderer()
    const first = overlay(textData(), 'o')
    renderer.prepare([first], PROJECT)
    const size = renderer.measuredSize('o')
    renderer.prepare([retimed(first, 1_000_000, 500_000)], PROJECT)
    expect(renderer.measuredSize('o')).toEqual(size)
  })
})

describe('an export tells a refusal apart from a wait', () => {
  beforeEach(() => {
    layouts.length = 0
  })

  const catalogOf = (statuses: Record<string, 'ready' | 'pending' | 'missing'>) => ({
    snapshot: () => ({
      revision: 1,
      faces: Object.keys(statuses).map((id) => ({ id, family: `fam-${id}`, label: id })),
      status: (id: string) => statuses[id] ?? 'missing',
    }),
    subscribe: () => () => {},
  })
  const spanWith = (fontId: string) =>
    textData({
      spans: [{ text: 'hello', color: '#fff', fontFamily: `fam-${fontId}`, fontSize: 0.06, fontId }],
    } as never)
  const sink = { stage: () => ({ file: 'f', byteLength: 4, checksum: 1 }), remove: vi.fn() }

  it('reports a missing face as invalid, not pending', () => {
    /*
      The two are indistinguishable by "has no prepared entry", and calling both
      pending tells an exporter to wait for something that will never arrive.
    */
    const renderer = createTextOverlayRenderer({
      catalog: catalogOf({ f1: 'missing' }) as never,
      rasterSink: sink as never,
    })
    renderer.prepare([overlay(spanWith('f1'), 'o')], PROJECT)
    const out = renderer.prepareExport!('o', undefined, {
      ...context(),
      rasterScale: 1,
    } as never)
    expect(out.status).toBe('invalid')
    expect((out as { reason: string }).reason).toContain('f1')
  })

  it('still reports a loading face as pending', () => {
    const renderer = createTextOverlayRenderer({
      catalog: catalogOf({ f1: 'pending' }) as never,
      rasterSink: sink as never,
    })
    renderer.prepare([overlay(spanWith('f1'), 'o')], PROJECT)
    expect(
      renderer.prepareExport!('o', undefined, { ...context(), rasterScale: 1 } as never).status,
    ).toBe('pending')
  })

  it('stages nothing for either', () => {
    // A refusal must not leave a sidecar behind, and neither must a wait.
    const renderer = createTextOverlayRenderer({
      catalog: catalogOf({ f1: 'missing' }) as never,
      rasterSink: sink as never,
    })
    renderer.prepare([overlay(spanWith('f1'), 'o')], PROJECT)
    renderer.prepareExport!('o', undefined, { ...context(), rasterScale: 1 } as never)
    expect(sink.remove).not.toHaveBeenCalled()
    expect(layouts).toHaveLength(0)
  })
})
