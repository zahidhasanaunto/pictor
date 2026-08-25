import { type TextLayerData } from './types'

/**
 * Renderer-free text measurement estimate (average glyph width model).
 * The Skia renderer measures exactly with Paragraph; this estimate backs
 * hit-testing and fit-to-canvas in headless/core contexts. Units are
 * document-width units, matching fontSize (0..1 of document width).
 */
export const AVG_GLYPH_WIDTH = 0.55 // × fontSize per character

export interface TextEstimate {
  width: number
  height: number
  lines: number
}

export function estimateTextSize(data: TextLayerData): TextEstimate {
  const maxWidth = data.maxWidth
  let lines = 0
  let widest = 0
  for (const span of data.spans) {
    const lineHeight = span.lineHeight ?? 1.2
    const charW = span.fontSize * AVG_GLYPH_WIDTH
    for (const rawLine of span.text.split('\n')) {
      const lineWidth = rawLine.length * charW
      const wrapped = Math.max(1, Math.ceil(lineWidth / Math.max(1e-6, maxWidth)))
      lines += wrapped * lineHeight
      widest = Math.max(widest, Math.min(lineWidth, maxWidth))
    }
    if (span.text.length === 0) lines += lineHeight
  }
  const height = data.spans.reduce((h, span) => {
    void h
    return lines * span.fontSize
  }, 0)
  return { width: Math.max(1e-6, widest), height: Math.max(1e-6, height), lines: Math.round(lines) }
}
