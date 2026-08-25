import { corePlugin } from './corePlugin'
import {
  type AdjustmentKey,
  type EditorPlugin,
  type EditorProfile,
  type LayerTypeDefinition,
  type LutDefinition,
  type Migration,
  type ToolDefinition,
} from './types'

export const ALL_ADJUSTMENTS: AdjustmentKey[] = [
  'brightness',
  'contrast',
  'saturation',
  'warmth',
  'tint',
  'exposure',
  'highlights',
  'shadows',
  'fade',
  'structure',
  'sharpen',
  'grain',
  'vignette',
]

export interface EditorRegistry {
  profile: EditorProfile
  layerTypes: ReadonlyMap<string, LayerTypeDefinition<any, any>>
  /** Ordered per profile.tools. */
  tools: ToolDefinition[]
  /** Ordered per profile.luts, or registration order when the profile has no list. */
  luts: LutDefinition[]
  /** Ordered per profile.adjustments, defaulting to all 13. */
  adjustments: AdjustmentKey[]
  fonts: Array<{ family: string; source: unknown }>
  /** All layer-type migrations, for deserializing plugin layers. */
  migrations: Migration[]
}

export class RegistryError extends Error {}

/**
 * Build the editor registry from plugins + profile. Built-ins are themselves
 * a plugin (`corePlugin`) registered first — proving the plugin API is
 * sufficient. Duplicate ids and unknown profile references throw at init:
 * fail loudly at startup, never at render time.
 */
export function createRegistry(
  profile: EditorProfile,
  plugins: EditorPlugin[] = [],
): EditorRegistry {
  const layerTypes = new Map<string, LayerTypeDefinition<any, any>>()
  const toolMap = new Map<string, ToolDefinition>()
  const lutMap = new Map<string, LutDefinition>()
  const fonts: Array<{ family: string; source: unknown }> = []
  const migrations: Migration[] = []
  const pluginIds = new Set<string>()

  for (const plugin of [corePlugin, ...plugins]) {
    if (pluginIds.has(plugin.id)) throw new RegistryError(`duplicate plugin id "${plugin.id}"`)
    pluginIds.add(plugin.id)
    for (const lt of plugin.layerTypes ?? []) {
      if (layerTypes.has(lt.type)) throw new RegistryError(`duplicate layer type "${lt.type}"`)
      layerTypes.set(lt.type, lt)
      if (lt.migrate) migrations.push(...lt.migrate)
    }
    for (const tool of plugin.tools ?? []) {
      if (toolMap.has(tool.id)) throw new RegistryError(`duplicate tool id "${tool.id}"`)
      toolMap.set(tool.id, tool)
    }
    for (const lut of plugin.luts ?? []) {
      if (lutMap.has(lut.id)) throw new RegistryError(`duplicate LUT id "${lut.id}"`)
      lutMap.set(lut.id, lut)
    }
    for (const font of plugin.fonts ?? []) fonts.push(font)
  }

  const tools = profile.tools.map((id) => {
    const tool = toolMap.get(id)
    if (!tool) throw new RegistryError(`profile "${profile.id}" references unknown tool "${id}"`)
    return tool
  })

  let luts: LutDefinition[]
  if (profile.luts) {
    luts = profile.luts.map((id) => {
      const lut = lutMap.get(id)
      if (!lut) throw new RegistryError(`profile "${profile.id}" references unknown LUT "${id}"`)
      return lut
    })
  } else {
    luts = [...lutMap.values()]
  }

  return {
    profile,
    layerTypes,
    tools,
    luts,
    adjustments: profile.adjustments ?? ALL_ADJUSTMENTS,
    fonts,
    migrations,
  }
}
