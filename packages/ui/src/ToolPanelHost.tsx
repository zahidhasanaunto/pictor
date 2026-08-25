import { useEditor, useTools, type ToolPanelProps } from '@pictor/core'
import React, { type ComponentType } from 'react'
import { AdjustPanel } from './panels/AdjustPanel'
import { CropPanel } from './panels/CropPanel'
import { FilterStrip } from './panels/FilterStrip'

/** Built-in panels for the built-in tool ids. Pure — unit tested. */
export function resolvePanel(
  toolId: string | null,
  pluginPanel: unknown,
  builtins: Record<string, ComponentType> = BUILTIN_PANELS,
): ComponentType<Partial<ToolPanelProps>> | null {
  if (!toolId) return null
  if (pluginPanel) return pluginPanel as ComponentType<Partial<ToolPanelProps>>
  return (builtins[toolId] as ComponentType<Partial<ToolPanelProps>>) ?? null
}

export const BUILTIN_PANELS: Record<string, ComponentType> = {
  filter: FilterStrip,
  adjust: AdjustPanel,
  crop: CropPanel,
}

/** Renders the active tool's panel — plugin-provided Panel wins over built-ins. */
export function ToolPanelHost() {
  const { activeTool, document, selection, dispatch, setActiveTool } = useEditor()
  const tools = useTools()
  const tool = tools.find((t) => t.id === activeTool)
  const Panel = resolvePanel(activeTool, tool?.Panel)
  if (!Panel) return null
  return (
    <Panel
      document={document}
      selection={selection}
      dispatch={dispatch}
      close={() => setActiveTool(null)}
    />
  )
}
