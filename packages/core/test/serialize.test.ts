import { describe, expect, it } from 'vitest'
import {
  createDocument,
  deserialize,
  DeserializeError,
  SCHEMA_VERSION,
  serialize,
  type Migration,
  type ImageLayerData,
} from '../src'
import { doc, imageLayer } from './helpers'

describe('serialize / deserialize', () => {
  it('round-trips optional layout pixel alignment without altering old images', () => {
    const image = imageLayer('layout')
    const base = doc({ ...image, data: { ...(image.data as ImageLayerData), pixelSnap: true } })
    expect(deserialize(serialize(base))).toEqual(base)
    const legacy = doc(imageLayer('legacy'))
    expect(deserialize(serialize(legacy))).toEqual(legacy)
    expect(deserialize(serialize(legacy)).layers[0]!.data).not.toHaveProperty('pixelSnap')
  })
  it('round-trips deep-equal', () => {
    const base = doc(imageLayer('a'), imageLayer('b'))
    expect(deserialize(serialize(base))).toEqual(base)
  })

  it('unknown layer types survive a round-trip untouched', () => {
    const base = doc({
      id: 'x',
      type: 'acme.poll',
      transform: { x: 0.5, y: 0.5, scale: 1, rotation: 0 },
      opacity: 1,
      blendMode: 'normal',
      data: { question: 'ship it?', options: ['yes', 'also yes'] },
    })
    const restored = deserialize(serialize(base))
    expect(restored.layers[0]).toEqual(base.layers[0])
  })

  it('a v0→v1 migration fixture upgrades', () => {
    const legacy = JSON.stringify({
      id: 'old',
      size: { width: 100, height: 100 },
      background: { kind: 'color', color: '#000' },
      layers: [],
      schemaVersion: 0,
      legacyField: true,
    })
    const migrations: Migration[] = [
      {
        from: 0,
        to: 1,
        up: (d) => {
          const { legacyField: _drop, ...rest } = d
          return { ...rest, meta: { migrated: true } }
        },
      },
    ]
    const restored = deserialize(legacy, migrations)
    expect(restored.schemaVersion).toBe(SCHEMA_VERSION)
    expect(restored.meta).toEqual({ migrated: true })
    expect('legacyField' in restored).toBe(false)
  })

  it('throws when a migration step is missing', () => {
    const legacy = serialize({ ...createDocument({ size: { width: 1, height: 1 } }), schemaVersion: 0 })
    expect(() => deserialize(legacy)).toThrow(DeserializeError)
  })

  it('rejects documents from the future', () => {
    const future = serialize({ ...doc(), schemaVersion: SCHEMA_VERSION + 1 })
    expect(() => deserialize(future)).toThrow(/newer/)
  })

  it('rejects invalid JSON and malformed documents', () => {
    expect(() => deserialize('{nope')).toThrow(DeserializeError)
    expect(() => deserialize('null')).toThrow(DeserializeError)
    expect(() => deserialize('{"id":"x"}')).toThrow(DeserializeError)
    expect(() => deserialize(JSON.stringify({ id: 'x', size: { width: 1, height: 1 }, layers: 'no', schemaVersion: 1 }))).toThrow(/layers/)
  })
})
