import { describe, expect, it } from 'vitest'
import {
  deserialize,
  isInertTint,
  needsTinting,
  NO_TINT,
  parseHexColor,
  reduce,
  SCHEMA_VERSION,
  serialize,
  tintPatch,
  tintUniform,
  tintingUniforms,
  TINT_MAX_MIX,
  type ImageLayerData,
  type Tinting,
} from '../src'
import { doc, imageLayer } from './helpers'

const TEAL = '#008080'
const AMBER = '#ffbf40'

describe('parseHexColor', () => {
  it('reads both the short and long forms', () => {
    expect(parseHexColor('#fff')).toEqual({ r: 1, g: 1, b: 1 })
    expect(parseHexColor('#ffffff')).toEqual({ r: 1, g: 1, b: 1 })
    expect(parseHexColor('#000')).toEqual({ r: 0, g: 0, b: 0 })
    expect(parseHexColor('008080')).toEqual({ r: 0, g: 128 / 255, b: 128 / 255 })
  })

  it('is case-insensitive and tolerates surrounding space', () => {
    expect(parseHexColor('  #FfBf40 ')).toEqual(parseHexColor('#ffbf40'))
  })

  it('returns null rather than a default for anything else', () => {
    // A typo must not silently become black — as a shadow tint that would look
    // like a plausible edit instead of a mistake.
    for (const bad of ['', '#', '#ff', '#fffff', '#gggggg', 'red', 'rgb(1,2,3)']) {
      expect(parseHexColor(bad)).toBeNull()
    }
  })
})

describe('inert tints', () => {
  it('treats absent, zero-strength and unparseable tints as doing nothing', () => {
    expect(isInertTint(undefined)).toBe(true)
    expect(isInertTint({ color: TEAL, strength: 0 })).toBe(true)
    expect(isInertTint({ color: 'nope', strength: 1 })).toBe(true)
    expect(isInertTint({ color: TEAL, strength: Number.NaN })).toBe(true)
    expect(isInertTint({ color: TEAL, strength: 0.3 })).toBe(false)
  })

  it('reports when the pass can be skipped entirely', () => {
    expect(needsTinting(undefined)).toBe(false)
    expect(needsTinting({})).toBe(false)
    expect(needsTinting({ shadows: { color: TEAL, strength: 0 } })).toBe(false)
    expect(needsTinting({ shadows: { color: TEAL, strength: 0.2 } })).toBe(true)
    expect(needsTinting({ highlights: { color: AMBER, strength: 0.2 } })).toBe(true)
  })
})

describe('tintUniform', () => {
  it('collapses an inert tint to an exact zero', () => {
    // Exactly zero, not merely small: that is what makes the no-op provable in
    // the shader rather than just invisible.
    expect(tintUniform(undefined)).toEqual(NO_TINT)
    expect(tintUniform({ color: TEAL, strength: 0 })).toEqual(NO_TINT)
    expect(tintUniform({ color: TEAL, strength: 0 }).mix).toBe(0)
  })

  it('scales strength by the documented maximum mix', () => {
    expect(tintUniform({ color: TEAL, strength: 1 }).mix).toBe(TINT_MAX_MIX)
    expect(tintUniform({ color: TEAL, strength: 0.5 }).mix).toBe(TINT_MAX_MIX / 2)
  })

  it('is monotonic in strength', () => {
    let previous = -1
    for (const strength of [0, 0.1, 0.25, 0.5, 0.75, 1]) {
      const mix = tintUniform({ color: TEAL, strength }).mix
      expect(mix).toBeGreaterThanOrEqual(previous)
      previous = mix
    }
  })

  it('clamps a strength outside 0..1', () => {
    expect(tintUniform({ color: TEAL, strength: 4 }).mix).toBe(TINT_MAX_MIX)
    expect(tintUniform({ color: TEAL, strength: -1 })).toEqual(NO_TINT)
  })

  it('passes the colour through as 0..1 channels', () => {
    expect(tintUniform({ color: '#ff0000', strength: 1 }).color).toEqual([1, 0, 0])
  })
})

describe('the two ends are independent', () => {
  it('one end never affects the other end`s uniforms', () => {
    const shadowsOnly = tintingUniforms({ shadows: { color: TEAL, strength: 1 } })
    expect(shadowsOnly.highlights).toEqual(NO_TINT)

    const highlightsOnly = tintingUniforms({ highlights: { color: AMBER, strength: 0.4 } })
    expect(highlightsOnly.shadows).toEqual(NO_TINT)

    // Setting both must produce exactly what each produced alone.
    const both = tintingUniforms({
      shadows: { color: TEAL, strength: 1 },
      highlights: { color: AMBER, strength: 0.4 },
    })
    expect(both.shadows).toEqual(shadowsOnly.shadows)
    expect(both.highlights).toEqual(highlightsOnly.highlights)
  })
})

describe('document integration', () => {
  const withTint = (tinting: Tinting) =>
    reduce(doc(imageLayer('a')), {
      type: 'layer/patchData',
      id: 'a',
      patch: { color: { tinting } },
    })
  const tintingOf = (d: ReturnType<typeof withTint>) =>
    (d.layers[0]!.data as ImageLayerData).color.tinting

  it('round-trips through serialization', () => {
    const base = withTint({
      shadows: { color: TEAL, strength: 0.6 },
      highlights: { color: AMBER, strength: 0.3 },
    })
    expect(tintingOf(deserialize(serialize(base)))).toEqual({
      shadows: { color: TEAL, strength: 0.6 },
      highlights: { color: AMBER, strength: 0.3 },
    })
  })

  it('needs no schema bump — a document without tinting loads and renders the same', () => {
    // Additive and optional, so nothing is reinterpreted and no migration is
    // needed; SCHEMA_VERSION stays where it is.
    const json = serialize(doc(imageLayer('a')))
    expect(JSON.parse(json).schemaVersion).toBe(SCHEMA_VERSION)
    const data = deserialize(json).layers[0]!.data as ImageLayerData
    expect(data.color.tinting).toBeUndefined()
    expect(needsTinting(data.color.tinting)).toBe(false)
  })

  it('clearing one end deletes its key and leaves the other alone', () => {
    const both = withTint({
      shadows: { color: TEAL, strength: 0.6 },
      highlights: { color: AMBER, strength: 0.3 },
    })
    const cleared = reduce(both, {
      type: 'layer/patchData',
      id: 'a',
      patch: { color: tintPatch('shadows', undefined) } as never,
    })
    expect(tintingOf(cleared)!.shadows).toBeUndefined()
    expect(tintingOf(cleared)!.highlights).toEqual({ color: AMBER, strength: 0.3 })
  })

  it('setting one end does not disturb the other', () => {
    const shadows = withTint({ shadows: { color: TEAL, strength: 0.6 } })
    const both = reduce(shadows, {
      type: 'layer/patchData',
      id: 'a',
      patch: { color: tintPatch('highlights', { color: AMBER, strength: 0.3 }) },
    })
    expect(tintingOf(both)).toEqual({
      shadows: { color: TEAL, strength: 0.6 },
      highlights: { color: AMBER, strength: 0.3 },
    })
  })
})
