import {
  createDocument,
  createRegistry,
  IDENTITY,
  layerBoxPx,
  layerNaturalSize,
  STORY_PROFILE,
  type Layer,
} from '@pictor-sdk/core'
import { describe, expect, it } from 'vitest'
import { layerPixelSize } from '../src/math/layout'
import { previewTransformFor } from '../src/math/preview'

const previews = [
  { layerId: 'a', transform: [{ scale: 2 }] },
  { layerId: 'b', transform: [{ rotate: 0.5 }] },
]

describe('preview transforms are preview-only', () => {
  it('apply to the matching layer in the preview', () => {
    expect(previewTransformFor(previews, 'a', false)).toBe(previews[0])
    expect(previewTransformFor(previews, 'b', false)).toBe(previews[1])
  })

  it('are dropped entirely for export', () => {
    expect(previewTransformFor(previews, 'a', true)).toBeUndefined()
    expect(previewTransformFor(previews, 'b', true)).toBeUndefined()
  })

  it('do not leak onto other layers', () => {
    expect(previewTransformFor(previews, 'c', false)).toBeUndefined()
  })

  it('tolerate an absent preview list', () => {
    expect(previewTransformFor(undefined, 'a', false)).toBeUndefined()
    expect(previewTransformFor(undefined, 'a', true)).toBeUndefined()
  })
})

// ─────────────────────────────────────────────────────────────
// Renderer / hit-test geometry agreement
// ─────────────────────────────────────────────────────────────

// createRegistry registers corePlugin itself; passing it again would
// trip the duplicate-plugin guard
const registry = createRegistry(STORY_PROFILE)
const doc = createDocument({ size: { width: 1080, height: 1920 } })

function layer(type: string, data: unknown, scale = 1): Layer {
  return {
    id: `${type}-1`,
    type,
    transform: { ...IDENTITY, scale },
    opacity: 1,
    blendMode: 'normal',
    data,
  }
}

const TEXT = layer('text', {
  spans: [{ text: 'PICTOR', fontFamily: 'System', fontSize: 0.06, color: '#fff' }],
  align: 'center',
  maxWidth: 0.9,
})

const STICKER = layer('sticker', {
  source: 's://demo',
  intrinsic: { width: 300, height: 200 },
})

describe('renderer and hit-test geometry agree', () => {
  it('for text layers', () => {
    for (const scale of [0.5, 1, 2.5]) {
      const l = { ...TEXT, transform: { ...TEXT.transform, scale } }
      const natural = layerNaturalSize(l, registry, doc)
      expect(layerPixelSize(natural, l.transform, doc)).toEqual(layerBoxPx(l, natural, doc))
    }
  })

  it('for sticker layers', () => {
    for (const scale of [0.5, 1, 2.5]) {
      const l = { ...STICKER, transform: { ...STICKER.transform, scale } }
      const natural = layerNaturalSize(l, registry, doc)
      expect(layerPixelSize(natural, l.transform, doc)).toEqual(layerBoxPx(l, natural, doc))
    }
  })

  it('a sticker keeps its source aspect ratio', () => {
    const natural = layerNaturalSize(STICKER, registry, doc)
    const box = layerBoxPx(STICKER, natural, doc)
    expect(box.width / box.height).toBeCloseTo(300 / 200, 6)
  })

  it('a sticker does not span the whole document at scale 1', () => {
    const natural = layerNaturalSize(STICKER, registry, doc)
    // regression: stickers used to render at document width regardless of
    // their natural size, 3.3x larger than their own touch target
    expect(natural.width).toBeLessThan(1)
    expect(layerBoxPx(STICKER, natural, doc).width).toBeLessThan(doc.size.width)
  })
})
