import { useEditor, useTools } from '@pictor-sdk/core'
import React from 'react'
import { Pressable, ScrollView, Text, View } from 'react-native'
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
        gap: theme.spacing.md,
        paddingHorizontal: theme.spacing.md,
        paddingVertical: theme.spacing.md,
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
            style={{ width: 72, alignItems: 'center', gap: 6, opacity: enabled ? 1 : 0.4 }}
          >
            <View style={{ width: 46, height: 46, borderRadius: 23, borderWidth: 1, borderColor: active ? theme.colors.accent : theme.colors.textMuted, backgroundColor: active ? theme.colors.surface : 'transparent', alignItems: 'center', justifyContent: 'center' }}>
              <Text style={{ color: active ? theme.colors.accent : theme.colors.text, fontSize: 18 }}>
                {tool.label.slice(0, 1)}
              </Text>
            </View>
            <Text
              style={{
                color: active ? theme.colors.accent : theme.colors.text,
                fontSize: theme.font.sizeSm,
                fontWeight: theme.font.weight,
              }}
              numberOfLines={1}
            >
              {tool.label}
            </Text>
          </Pressable>
        )
      })}
    </ScrollView>
  )
}
