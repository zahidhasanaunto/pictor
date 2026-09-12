import {
  createDocument,
  isBaseImageLayer,
  mediaBackgroundFromProfile,
  POST_PROFILE,
  STORY_PROFILE,
  type Layer,
  type Size,
} from '@pictor-sdk/core'
import { describe, expect, it } from 'vitest'
import {
  backgroundBlurSigma,
  backgroundColorMatrix,
  backgroundFillGeometry,
} from '../src/math/mediaBackground'

const CANVAS: Size = { width: 1080, height: 1920 }

function imageLayer(id: string): Layer {
  return {
    id,
    type: 'image',
    transform: { x: 0.5, y: 0.5, scale: 1, rotation: 0 },
    opacity: 1,
    blendMode: 'normal',
    data: { source: `s://${id}`, intrinsic: { width: 100, height: 100 }, color: { adjustments: {} } },
  }
}

function stickerLayer(id: string): Layer {
  return {
    id,
    type: 'sticker',
    transform: { x: 0.5, y: 0.5, scale: 1, rotation: 0 },
    opacity: 1,
    blendMode: 'normal',
    data: { source: `s://${id}`, intrinsic: { width: 100, height: 100 } },
  }
}

/** Apply a 4x5 colour matrix to an RGBA tuple in 0..1. */
function applyMatrix(m: number[], [r, g, b, a]: [number, number, number, number]) {
  const at = (row: number, col: number) => m[row * 5 + col] as number
  return [0, 1, 2, 3].map(
    (row) => at(row, 0) * r + at(row, 1) * g + at(row, 2) * b + at(row, 3) * a + at(row, 4),
  )
}

describe('background is profile-controlled', () => {
  it('the Story profile enables it', () => {
    expect(mediaBackgroundFromProfile(STORY_PROFILE.interaction?.media)).not.toBeNull()
  })

  it('Post rendering is unchanged — no media block, no background', () => {
    expect(mediaBackgroundFromProfile(POST_PROFILE.interaction?.media)).toBeNull()
  })

  it('a profile can switch it off explicitly', () => {
    expect(mediaBackgroundFromProfile({ background: false })).toBeNull()
  })

  it('a profile can override the look', () => {
    const bg = mediaBackgroundFromProfile({ background: { blur: 0.1, darken: 0.5, desaturate: 0 } })
    expect(bg).toEqual({ blur: 0.1, darken: 0.5, desaturate: 0 })
  })
})

describe('only the base media gets a background', () => {
  const doc = createDocument({
    size: CANVAS,
    layers: [imageLayer('base'), stickerLayer('sticker'), imageLayer('overlay')],
  })

  it('the bottom-most image is the base', () => {
    expect(isBaseImageLayer(doc.layers, 'base')).toBe(true)
  })

  it('an overlay image is not the base, so it renders no background', () => {
    expect(isBaseImageLayer(doc.layers, 'overlay')).toBe(false)
  })

  it('a non-image bottom layer means there is no base media', () => {
    const drawFirst = createDocument({
      size: CANVAS,
      layers: [stickerLayer('s'), imageLayer('img')],
    })
    expect(isBaseImageLayer(drawFirst.layers, 'img')).toBe(false)
    expect(isBaseImageLayer(drawFirst.layers, 's')).toBe(false)
  })

  it('an empty document has no base media', () => {
    expect(isBaseImageLayer([], 'anything')).toBe(false)
  })
})

describe('fill geometry covers the canvas', () => {
  it('a landscape source is scaled to cover and centred', () => {
    const fill = backgroundFillGeometry({ width: 4000, height: 2250 }, CANVAS)
    expect(fill.width).toBeGreaterThanOrEqual(CANVAS.width - 1e-6)
    expect(fill.height).toBeGreaterThanOrEqual(CANVAS.height - 1e-6)
    // centred: equal overhang on both sides
    expect(fill.x + fill.width / 2).toBeCloseTo(CANVAS.width / 2, 6)
    expect(fill.y + fill.height / 2).toBeCloseTo(CANVAS.height / 2, 6)
  })

  it('a portrait source also covers', () => {
    const fill = backgroundFillGeometry({ width: 1080, height: 2400 }, CANVAS)
    expect(fill.width).toBeGreaterThanOrEqual(CANVAS.width - 1e-6)
    expect(fill.height).toBeGreaterThanOrEqual(CANVAS.height - 1e-6)
  })

  it('never distorts the source', () => {
    for (const intrinsic of [
      { width: 4000, height: 2250 },
      { width: 1080, height: 2400 },
      { width: 900, height: 900 },
    ]) {
      const fill = backgroundFillGeometry(intrinsic, CANVAS)
      expect(fill.width / fill.height).toBeCloseTo(intrinsic.width / intrinsic.height, 8)
    }
  })

  it('degenerate intrinsics fall back to the canvas rather than dividing by zero', () => {
    const fill = backgroundFillGeometry({ width: 0, height: 0 }, CANVAS)
    expect(fill).toEqual({ x: 0, y: 0, width: CANVAS.width, height: CANVAS.height })
  })
})

describe('blur sigma stays in document space', () => {
  it('is a fraction of document width', () => {
    expect(backgroundBlurSigma({ blur: 0.05, darken: 0, desaturate: 0 }, CANVAS)).toBeCloseTo(54, 6)
  })

  it('does not depend on the preview or export scale', () => {
    // the same document yields the same sigma however it is later rasterised
    const a = backgroundBlurSigma({ blur: 0.05, darken: 0, desaturate: 0 }, CANVAS)
    const b = backgroundBlurSigma({ blur: 0.05, darken: 0, desaturate: 0 }, { ...CANVAS })
    expect(a).toBe(b)
  })

  it('a zero blur is allowed and negative is floored', () => {
    expect(backgroundBlurSigma({ blur: 0, darken: 0, desaturate: 0 }, CANVAS)).toBe(0)
    expect(backgroundBlurSigma({ blur: -1, darken: 0, desaturate: 0 }, CANVAS)).toBe(0)
  })
})

describe('background colour grading', () => {
  it('is the identity when nothing is asked for', () => {
    const m = backgroundColorMatrix(0, 0)
    for (const colour of [
      [1, 0, 0, 1],
      [0.2, 0.6, 0.9, 1],
    ] as Array<[number, number, number, number]>) {
      const out = applyMatrix(m, colour)
      expect(out[0]).toBeCloseTo(colour[0], 6)
      expect(out[1]).toBeCloseTo(colour[1], 6)
      expect(out[2]).toBeCloseTo(colour[2], 6)
    }
  })

  it('full desaturation collapses channels to one luma value', () => {
    const out = applyMatrix(backgroundColorMatrix(0, 1), [0.2, 0.6, 0.9, 1])
    expect(out[0]).toBeCloseTo(out[1] as number, 8)
    expect(out[1]).toBeCloseTo(out[2] as number, 8)
    expect(out[0]).toBeCloseTo(0.213 * 0.2 + 0.715 * 0.6 + 0.072 * 0.9, 6)
  })

  it('darkening scales every channel toward black', () => {
    const out = applyMatrix(backgroundColorMatrix(0.5, 0), [1, 1, 1, 1])
    expect(out[0]).toBeCloseTo(0.5, 6)
    expect(out[1]).toBeCloseTo(0.5, 6)
    expect(out[2]).toBeCloseTo(0.5, 6)
  })

  it('leaves alpha alone', () => {
    expect(applyMatrix(backgroundColorMatrix(0.4, 0.7), [0.3, 0.4, 0.5, 1])[3]).toBeCloseTo(1, 8)
  })

  it('the Story default darkens and desaturates without clipping', () => {
    const bg = mediaBackgroundFromProfile(STORY_PROFILE.interaction?.media)!
    const out = applyMatrix(backgroundColorMatrix(bg.darken, bg.desaturate), [0.8, 0.4, 0.2, 1])
    for (const channel of out.slice(0, 3)) {
      expect(channel).toBeGreaterThanOrEqual(0)
      expect(channel).toBeLessThanOrEqual(1)
    }
    // visibly darker than the source
    expect(out[0]).toBeLessThan(0.8)
  })

  it('clamps out-of-range inputs instead of producing a wild matrix', () => {
    const out = applyMatrix(backgroundColorMatrix(5, 5), [1, 1, 1, 1])
    expect(out[0]).toBeCloseTo(0, 6)
  })
})
