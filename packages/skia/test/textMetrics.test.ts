import { describe, expect, it } from 'vitest'
import { estimateTextSize, type TextLayerData, type TextSpan } from '@pictor-sdk/core'
import { fontFamiliesFor, hasVisibleText, textMetricsFor } from '../src/renderers/textMetrics'

const span = (over: Partial<TextSpan> = {}): TextSpan => ({
  text: 'hello',
  fontFamily: 'System',
  fontSize: 0.08,
  color: '#ffffff',
  ...over,
})

const data = (over: Partial<TextLayerData> = {}): TextLayerData => ({
  spans: [span()],
  align: 'center',
  maxWidth: 0.9,
  ...over,
})

const PREVIEW = 1080
const EXPORT = 4320 // the same document at 4x

describe('text metrics scale with the document', () => {
  it('font size is a fraction of document width', () => {
    expect(textMetricsFor(span({ fontSize: 0.08 }), data(), PREVIEW).fontSize).toBeCloseTo(86.4, 6)
  })

  it('every length scales by the same factor, so 4x export matches preview', () => {
    const s = span({ fontSize: 0.08, letterSpacing: 0.004 })
    const d = data({
      spans: [s],
      shadow: { color: '#000', blur: 0.01, dx: 0.005, dy: -0.002 },
      stroke: { color: '#000', width: 0.003 },
    })
    const preview = textMetricsFor(s, d, PREVIEW)
    const exported = textMetricsFor(s, d, EXPORT)
    const factor = EXPORT / PREVIEW
    expect(exported.fontSize / preview.fontSize).toBeCloseTo(factor, 10)
    expect(exported.letterSpacing! / preview.letterSpacing!).toBeCloseTo(factor, 10)
    expect(exported.strokeWidth! / preview.strokeWidth!).toBeCloseTo(factor, 10)
    expect(exported.shadow!.blurRadius / preview.shadow!.blurRadius).toBeCloseTo(factor, 10)
    expect(exported.shadow!.offset.x / preview.shadow!.offset.x).toBeCloseTo(factor, 10)
    expect(exported.shadow!.offset.y / preview.shadow!.offset.y).toBeCloseTo(factor, 10)
  })

  it('line height is a multiplier and must not be scaled', () => {
    const s = span({ lineHeight: 1.4 })
    expect(textMetricsFor(s, data({ spans: [s] }), PREVIEW).heightMultiplier).toBe(1.4)
    expect(textMetricsFor(s, data({ spans: [s] }), EXPORT).heightMultiplier).toBe(1.4)
  })

  it('omits what the layer does not set', () => {
    const metrics = textMetricsFor(span(), data(), PREVIEW)
    expect(metrics.letterSpacing).toBeUndefined()
    expect(metrics.heightMultiplier).toBeUndefined()
    expect(metrics.shadow).toBeUndefined()
    expect(metrics.strokeWidth).toBeUndefined()
  })

  it('keeps a negative shadow offset negative', () => {
    const d = data({ shadow: { color: '#000', blur: 0.01, dx: -0.01, dy: -0.02 } })
    const metrics = textMetricsFor(span(), d, PREVIEW)
    expect(metrics.shadow!.offset.x).toBeLessThan(0)
    expect(metrics.shadow!.offset.y).toBeLessThan(0)
  })
})

describe('font fallback', () => {
  it('appends the system face so a span never resolves to nothing', () => {
    // a custom family that has not loaded, or failed to, must still render
    expect(fontFamiliesFor(span({ fontFamily: 'AcmeSans' }))).toEqual(['AcmeSans', 'System'])
  })

  it('does not list the system face twice', () => {
    expect(fontFamiliesFor(span({ fontFamily: 'System' }))).toEqual(['System'])
  })
})

describe('hasVisibleText', () => {
  it('is false for an empty layer', () => {
    expect(hasVisibleText(data({ spans: [span({ text: '' })] }))).toBe(false)
    expect(hasVisibleText(data({ spans: [] }))).toBe(false)
  })

  it('is true once anything is typed, including whitespace', () => {
    expect(hasVisibleText(data({ spans: [span({ text: ' ' })] }))).toBe(true)
  })
})

describe('hit-test estimate tracks the text', () => {
  it('grows with the number of lines', () => {
    const one = estimateTextSize(data({ spans: [span({ text: 'one' })] }))
    const three = estimateTextSize(data({ spans: [span({ text: 'one\ntwo\nthree' })] }))
    expect(three.height).toBeGreaterThan(one.height)
    expect(three.lines).toBeGreaterThan(one.lines)
  })

  it('grows with font size', () => {
    const small = estimateTextSize(data({ spans: [span({ fontSize: 0.04 })] }))
    const large = estimateTextSize(data({ spans: [span({ fontSize: 0.16 })] }))
    expect(large.height).toBeGreaterThan(small.height)
  })

  it('never collapses to zero for empty text, so the layer stays selectable', () => {
    const empty = estimateTextSize(data({ spans: [span({ text: '' })] }))
    expect(empty.width).toBeGreaterThan(0)
    expect(empty.height).toBeGreaterThan(0)
  })

  it('handles emoji and non-Latin text without throwing', () => {
    for (const text of ['🙂🙂🙂', 'বাংলা লেখা', 'こんにちは', 'مرحبا']) {
      const size = estimateTextSize(data({ spans: [span({ text })] }))
      expect(size.width).toBeGreaterThan(0)
      expect(size.height).toBeGreaterThan(0)
    }
  })

  it('never exceeds the layer maxWidth', () => {
    const wide = estimateTextSize(
      data({ maxWidth: 0.5, spans: [span({ text: 'a very long single line of text indeed' })] }),
    )
    expect(wide.width).toBeLessThanOrEqual(0.5)
  })
})
