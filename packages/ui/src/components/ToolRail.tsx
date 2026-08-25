import { useEditor, useTools } from '@pictor/core'
import React from 'react'
import { Pressable, ScrollView, Text } from 'react-native'
import { useTheme } from '../theme'

/** The toolbar IS profile.tools — rendered from the registry, never hardcoded. */
export function ToolRail() {
  const { activeTool, setActiveTool, document, selection, dispatch } = useEditor()
  const tools = useTools()
  const theme = useTheme()
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={{
        gap: theme.spacing.sm,
        paddingHorizontal: theme.spacing.md,
        paddingVertical: theme.spacing.sm,
      }}
      style={{ flexGrow: 0, backgroundColor: theme.colors.background }}
    >
      {tools.map((tool) => {
        const enabled = tool.isEnabled ? tool.isEnabled({ document, selection }) : true
        const active = activeTool === tool.id
        return (
          <Pressable
            key={tool.id}
            disabled={!enabled}
            onPress={() => {
              if (tool.onActivate) {
                tool.onActivate({ document, dispatch })
              } else {
                setActiveTool(active ? null : tool.id)
              }
            }}
            style={{
              paddingHorizontal: theme.spacing.md,
              paddingVertical: theme.spacing.sm,
              borderRadius: theme.radii.md,
              backgroundColor: active ? theme.colors.surface : 'transparent',
              opacity: enabled ? 1 : 0.4,
            }}
          >
            <Text
              style={{
                color: active ? theme.colors.accent : theme.colors.text,
                fontSize: theme.font.size,
                fontWeight: theme.font.weight,
              }}
            >
              {tool.label}
            </Text>
          </Pressable>
        )
      })}
    </ScrollView>
  )
}
