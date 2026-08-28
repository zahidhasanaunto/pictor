import { describe, expect, it } from 'vitest'
import {
  ALL_ADJUSTMENTS,
  createRegistry,
  POST_PROFILE,
  RegistryError,
  STORY_PROFILE,
  type EditorPlugin,
} from '../src'

describe('registry', () => {
  it('registers built-ins through corePlugin and resolves profile tools in order', () => {
    const registry = createRegistry(POST_PROFILE)
    expect([...registry.layerTypes.keys()]).toEqual(['image', 'text', 'draw', 'sticker', 'shape'])
    expect(registry.tools.map((t) => t.id)).toEqual(['filter', 'lux', 'adjust', 'color', 'tilt', 'perspective', 'crop'])
    expect(registry.adjustments).toEqual(ALL_ADJUSTMENTS)
  })

  it('story profile resolves too', () => {
    const registry = createRegistry(STORY_PROFILE)
    expect(registry.tools.map((t) => t.id)).toEqual([
      'media',
      'addPhoto',
      'sticker',
      'text',
      'draw',
      'filter',
      'lux',
      'adjust',
      'color',
      'tilt',
      'layout',
      'layers',
    ])
    expect(createRegistry(POST_PROFILE).tools.some((tool) => tool.id === 'layers')).toBe(false)
  })

  it('duplicate layer type throws', () => {
    const plugin: EditorPlugin = {
      id: 'dupe',
      layerTypes: [{ type: 'image', defaultData: {}, render: () => null }],
    }
    expect(() => createRegistry(POST_PROFILE, [plugin])).toThrow(RegistryError)
  })

  it('duplicate tool / LUT / plugin ids throw', () => {
    expect(() =>
      createRegistry(POST_PROFILE, [{ id: 'p', tools: [{ id: 'filter', label: 'x' }] }]),
    ).toThrow(/duplicate tool/)
    expect(() =>
      createRegistry(POST_PROFILE, [
        { id: 'p1', luts: [{ id: 'l1', label: 'a', source: 1 }] },
        { id: 'p2', luts: [{ id: 'l1', label: 'b', source: 2 }] },
      ]),
    ).toThrow(/duplicate LUT/)
    expect(() => createRegistry(POST_PROFILE, [{ id: 'pictor.core' }])).toThrow(/duplicate plugin/)
  })

  it('profile with unknown tool id throws at init', () => {
    expect(() =>
      createRegistry({ ...POST_PROFILE, tools: ['filter', 'time-travel'] }),
    ).toThrow(/unknown tool "time-travel"/)
  })

  it('profile.luts selects and orders a subset; unknown LUT id throws', () => {
    const pack: EditorPlugin = {
      id: 'pack',
      luts: [
        { id: 'a', label: 'A', source: 1 },
        { id: 'b', label: 'B', source: 2 },
        { id: 'c', label: 'C', source: 3 },
      ],
    }
    const registry = createRegistry({ ...POST_PROFILE, luts: ['c', 'a'] }, [pack])
    expect(registry.luts.map((l) => l.id)).toEqual(['c', 'a'])
    expect(() => createRegistry({ ...POST_PROFILE, luts: ['nope'] }, [pack])).toThrow(
      /unknown LUT/,
    )
    // no profile list → registration order
    expect(createRegistry(POST_PROFILE, [pack]).luts.map((l) => l.id)).toEqual(['a', 'b', 'c'])
  })

  it('collects fonts and layer-type migrations from plugins', () => {
    const plugin: EditorPlugin = {
      id: 'p',
      fonts: [{ family: 'Inter', source: 'inter.ttf' }],
      layerTypes: [
        {
          type: 'acme.thing',
          defaultData: {},
          render: () => null,
          migrate: [{ from: 1, to: 2, up: (d) => d }],
        },
      ],
    }
    const registry = createRegistry(POST_PROFILE, [plugin])
    expect(registry.fonts).toHaveLength(1)
    expect(registry.migrations).toHaveLength(1)
  })
})
