import {
  createId,
  useEditor,
  useEditorStore,
  type TextLayerData,
  type TextSpan,
} from '@pictor-sdk/core'
import React from 'react'
import { Pressable, ScrollView, Text, TextInput, View } from 'react-native'
import { useTheme } from '../theme'
import { Slider } from '../components/Slider'

const SWATCHES = ['#ffffff', '#000000', '#ed4956', '#ffe25c', '#78de85', '#4dc4ff', '#a15fed']
const ALIGNS = ['left', 'center', 'right'] as const
const FILL_MODES = [undefined, 'solid', 'perLine'] as const

/**
 * Text tab: add a text layer, then edit the selected one — content, font,
 * size, color, alignment, and the fill treatment (solid / per-line
 * @experimental). Editing happens in the panel for v0.2; DECISION:
 * on-canvas edit-in-place needs a native text-input overlay pass, deferred.
 */
export function TextPanel() {
  const { document, selection, dispatch, select } = useEditor()
  const store = useEditorStore()
  const theme = useTheme()

  const selected = document.layers.find(
    (l) => l.type === 'text' && selection.includes(l.id),
  )
  const data = selected ? (selected.data as TextLayerData) : null
  const span: TextSpan | null = data?.spans[0] ?? null

  const addText = () => {
    const id = createId('text')
    dispatch({
      type: 'layer/add',
      layer: {
        id,
        type: 'text',
        transform: { x: 0.5, y: 0.4, scale: 1, rotation: 0 },
        opacity: 1,
        blendMode: 'normal',
        data: {
          spans: [{ text: 'Tap to edit', fontFamily: 'System', fontSize: 0.07, color: '#ffffff' }],
          align: 'center',
          maxWidth: 0.9,
        } satisfies TextLayerData,
      },
    })
    select([id])
  }

  const patchSpan = (patch: Partial<TextSpan>) => {
    if (!selected || !span) return
    dispatch({
      type: 'layer/patchData',
      id: selected.id,
      patch: { spans: [{ ...span, ...patch }, ...(data!.spans.slice(1) ?? [])] },
    })
  }

  const fonts = ['System', ...store.registry.fonts.map((f) => f.family)]

  if (!selected || !span || !data) {
    return (
      <View style={{ backgroundColor: theme.colors.background, padding: theme.spacing.md, alignItems: 'center' }}>
        <Pressable
          onPress={addText}
          style={{
            paddingHorizontal: theme.spacing.lg,
            paddingVertical: theme.spacing.sm,
            borderRadius: theme.radii.md,
            backgroundColor: theme.colors.surface,
          }}
        >
          <Text style={{ color: theme.colors.accent, fontSize: theme.font.size, fontWeight: theme.font.weight }}>
            + Add text
          </Text>
        </Pressable>
      </View>
    )
  }

  const cycleAlign = () => {
    const next = ALIGNS[(ALIGNS.indexOf(data.align) + 1) % ALIGNS.length]!
    dispatch({ type: 'layer/patchData', id: selected.id, patch: { align: next } })
  }

  const cycleFill = () => {
    const current = data.fill?.mode
    const index = FILL_MODES.indexOf(current as (typeof FILL_MODES)[number])
    const next = FILL_MODES[(index + 1) % FILL_MODES.length]
    dispatch({
      type: 'layer/patchData',
      id: selected.id,
      patch: {
        fill: next
          ? { color: span.color === '#000000' ? '#ffffff' : '#000000', radius: 0.012, padding: 0.012, mode: next }
          : undefined,
      },
    })
  }

  return (
    <View style={{ backgroundColor: theme.colors.background }}>
      <View style={{ paddingHorizontal: theme.spacing.md }}>
        <TextInput
          value={span.text}
          onChangeText={(text) => patchSpan({ text })}
          multiline
          placeholder="Your text"
          placeholderTextColor={theme.colors.textMuted}
          style={{
            color: theme.colors.text,
            backgroundColor: theme.colors.surface,
            borderRadius: theme.radii.sm,
            padding: theme.spacing.sm,
            fontSize: theme.font.size,
          }}
        />
        <Slider
          value={span.fontSize}
          min={0.02}
          max={0.2}
          centered={false}
          onStart={() => dispatch({ type: 'history/beginBatch', label: 'font size' })}
          onChange={(fontSize) => patchSpan({ fontSize })}
          onEnd={() => dispatch({ type: 'history/endBatch' })}
        />
      </View>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ gap: theme.spacing.sm, paddingHorizontal: theme.spacing.md, alignItems: 'center', paddingBottom: theme.spacing.sm }}
        style={{ flexGrow: 0 }}
      >
        <Pressable onPress={cycleAlign} style={{ padding: theme.spacing.sm }}>
          <Text style={{ color: theme.colors.text, fontWeight: theme.font.weight }}>
            {data.align === 'left' ? '⇤' : data.align === 'center' ? '☰' : '⇥'}
          </Text>
        </Pressable>
        <Pressable onPress={cycleFill} style={{ padding: theme.spacing.sm }}>
          <Text style={{ color: data.fill ? theme.colors.accent : theme.colors.text, fontWeight: theme.font.weight }}>
            {data.fill?.mode === 'perLine' ? 'A⃞⃞' : 'A⃞'}
          </Text>
        </Pressable>
        {fonts.map((family) => (
          <Pressable key={family} onPress={() => patchSpan({ fontFamily: family })} style={{ padding: theme.spacing.sm }}>
            <Text
              style={{
                color: span.fontFamily === family ? theme.colors.accent : theme.colors.textMuted,
                fontSize: theme.font.sizeSm,
              }}
            >
              {family}
            </Text>
          </Pressable>
        ))}
        {SWATCHES.map((color) => (
          <Pressable
            key={color}
            onPress={() => patchSpan({ color })}
            style={{
              width: 24,
              height: 24,
              borderRadius: 12,
              backgroundColor: color,
              borderWidth: span.color === color ? 3 : 1,
              borderColor: span.color === color ? theme.colors.accent : theme.colors.track,
            }}
          />
        ))}
      </ScrollView>
    </View>
  )
}
