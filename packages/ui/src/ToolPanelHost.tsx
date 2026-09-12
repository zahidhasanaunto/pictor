import { useEditor, useTools, type ToolPanelProps } from '@pictor-sdk/core'
import React, { useEffect, useRef, type ComponentType } from 'react'
import { Pressable, Text, View } from 'react-native'
import { useTheme } from './theme'
import { AdjustPanel } from './panels/AdjustPanel'
import { AddPhotoPanel } from './panels/AddPhotoPanel'
import { ColorPanel } from './panels/ColorPanel'
import { CropPanel } from './panels/CropPanel'
import { DrawPanel } from './panels/DrawPanel'
import { FilterStrip } from './panels/FilterStrip'
import { LayoutPanel } from './panels/LayoutPanel'
import { LuxPanel } from './panels/LuxPanel'
import { MediaPanel } from './panels/MediaPanel'
import { LayersPanel } from './panels/LayersPanel'
import { PerspectivePanel } from './panels/PerspectivePanel'
import { StickerPanel } from './panels/StickerPanel'
import { TiltShiftPanel } from './panels/TiltShiftPanel'

/**
 * Built-in panels for the built-in tool ids. Pure — unit tested.
 *
 * `text` deliberately has no panel: the text tool is served by the full-screen
 * composer slot, which owns its own controls. Leaving a panel here would open a
 * second history batch alongside the composer's and render a bottom sheet
 * underneath it.
 */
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
  media: MediaPanel,
  addPhoto: AddPhotoPanel,
  filter: FilterStrip,
  adjust: AdjustPanel,
  lux: LuxPanel,
  color: ColorPanel,
  tilt: TiltShiftPanel,
  perspective: PerspectivePanel,
  crop: CropPanel,
  draw: DrawPanel,
  sticker: StickerPanel,
  layout: LayoutPanel,
  layers: LayersPanel,
}

/** Renders the active tool's panel — plugin-provided Panel wins over built-ins. */
export function ToolPanelHost() {
  const { activeTool, document, selection, dispatch, setActiveTool } = useEditor()
  const tools = useTools()
  const tool = tools.find((t) => t.id === activeTool)
  const Panel = resolvePanel(activeTool, tool?.Panel)
  const theme = useTheme()
  const finalized = useRef(false)

  useEffect(() => {
    if (!activeTool || !Panel) return
    finalized.current = false
    dispatch({ type: 'history/beginBatch', label: activeTool })
    return () => {
      if (!finalized.current) dispatch({ type: 'history/cancelBatch' })
    }
  }, [activeTool, Panel, dispatch])

  if (!Panel) return null
  const done = () => {
    finalized.current = true
    dispatch({ type: 'history/endBatch' })
    setActiveTool(null)
  }
  const cancel = () => {
    finalized.current = true
    dispatch({ type: 'history/cancelBatch' })
    setActiveTool(null)
  }
  return (
    <View style={{ backgroundColor: theme.colors.background, borderTopLeftRadius: theme.radii.lg, borderTopRightRadius: theme.radii.lg, overflow: 'hidden' }}>
      <Panel document={document} selection={selection} dispatch={dispatch} close={done} />
      <View style={{ height: 52, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderTopWidth: 1, borderTopColor: theme.colors.track, paddingHorizontal: theme.spacing.lg }}>
        <Pressable accessibilityRole="button" accessibilityLabel="Cancel edits" onPress={cancel}>
          <Text style={{ color: theme.colors.text, fontSize: theme.font.size }}>Cancel</Text>
        </Pressable>
        <Text style={{ color: theme.colors.text, fontSize: theme.font.size, fontWeight: theme.font.weight }}>
          {tool?.label ?? activeTool}
        </Text>
        <Pressable accessibilityRole="button" accessibilityLabel="Apply edits" onPress={done}>
          <Text style={{ color: theme.colors.accent, fontSize: theme.font.size, fontWeight: theme.font.weight }}>Done</Text>
        </Pressable>
      </View>
    </View>
  )
}
