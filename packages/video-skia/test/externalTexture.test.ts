import { describe, expect, it } from 'vitest'
import {
  externalTextureInfo,
  GL_NOT_PROTECTED,
  GL_TEXTURE_EXTERNAL_OES,
  textureTransform,
} from '../src/externalTexture'

/** The matrix every device tested reports for an uncropped SurfaceTexture. */
const FLIP_ONLY = [1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1, 0, 0, 1, 0, 1]

/** A 1088-wide buffer showing 1080: the alignment crop, plus the flip. */
const CROPPED = (() => {
  const m = [...FLIP_ONLY]
  m[0] = 1080 / 1088
  m[12] = 0
  return m
})()

const SIZE = 256

describe('glProtected is a number, never a boolean', () => {
  it('describes an external texture with a numeric glProtected', () => {
    const info = externalTextureInfo(7)
    expect(info.glProtected).toBe(0)
    expect(typeof info.glProtected).toBe('number')
  })

  it('uses the external OES target', () => {
    expect(externalTextureInfo(7).glTarget).toBe(GL_TEXTURE_EXTERNAL_OES)
    expect(GL_NOT_PROTECTED).toBe(0)
  })

  // JsiTextureInfo::fromValue reads glProtected with asNumber(). A boolean
  // throws "Value is false, expected a number" before Skia sees the texture,
  // which reads like a rejected texture and is not one.
  it('never yields a boolean, which the native side cannot read', () => {
    for (const id of [0, 1, 42]) {
      expect(typeof externalTextureInfo(id).glProtected).not.toBe('boolean')
    }
  })
})

describe('the SurfaceTexture matrix contributes its span, not its sign', () => {
  it('is the identity for a flip-only matrix', () => {
    // Skia's top-left image space already accounts for the bottom-left origin,
    // so honouring the sign as well flips the picture twice.
    expect(textureTransform(FLIP_ONLY, SIZE)).toEqual([
      { translateX: 0 },
      { translateY: 0 },
      { scaleX: 1 },
      { scaleY: 1 },
    ])
  })

  it('never scales negatively, whatever the matrix says', () => {
    const t = textureTransform(FLIP_ONLY, SIZE)
    expect(t[2].scaleX).toBeGreaterThan(0)
    expect(t[3].scaleY).toBeGreaterThan(0)
  })

  it('expands a 1088→1080 alignment crop to fill the destination', () => {
    const t = textureTransform(CROPPED, SIZE)
    expect(t[2].scaleX).toBeCloseTo(1088 / 1080, 6)
    expect(t[0].translateX).toBe(0)
    // The vertical axis is untouched by a horizontal crop.
    expect(t[3].scaleY).toBe(1)
    expect(t[1].translateY).toBe(0)
  })

  it('offsets a crop that does not start at the origin', () => {
    const m = [...FLIP_ONLY]
    m[0] = 0.5
    m[12] = 0.25
    const t = textureTransform(m, SIZE)
    expect(t[2].scaleX).toBeCloseTo(2, 6)
    expect(t[0].translateX).toBeCloseTo((-0.25 * SIZE) / 0.5, 6)
  })

  it('treats a degenerate span as one rather than dividing by zero', () => {
    const m = [...FLIP_ONLY]
    m[0] = 0
    m[5] = 0
    const t = textureTransform(m, SIZE)
    expect(Number.isFinite(t[2].scaleX)).toBe(true)
    expect(Number.isFinite(t[3].scaleY)).toBe(true)
  })

  it('is the identity for an already top-left, uncropped matrix', () => {
    const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
    expect(textureTransform(identity, SIZE)).toEqual([
      { translateX: 0 },
      { translateY: 0 },
      { scaleX: 1 },
      { scaleY: 1 },
    ])
  })
})
