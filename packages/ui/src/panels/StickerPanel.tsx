import { createId, useEditor, type Size } from '@pictor-sdk/core'
import React from 'react'
import { Image, Pressable, ScrollView, Text, View } from 'react-native'
import { useTheme } from '../theme'
import { useUiState } from '../uiState'

/**
 * One sticker offered by the panel.
 *
 * Supplied by the host: the library ships no sticker artwork, so what appears
 * here is entirely the app's own.
 */
export interface StickerAsset {
  id: string
  /** image source (require() result, {uri}, or URL string) */
  source: unknown
  intrinsic?: Size
  label?: string
}

/**
 * Sticker tab. Sticker catalogs are host-supplied — pass them via
 * <Editor stickers={…}> (or replace this panel through a plugin tool Panel).
 * DECISION: no sticker assets ship with the library (same reasoning as LUTs).
 */
export function StickerPanel() {
  const { dispatch, select } = useEditor()
  const theme = useTheme()
  const [stickers] = useUiState<StickerAsset[]>('stickers', [])

  const add = (sticker: StickerAsset) => {
    const id = createId('sticker')
    dispatch({
      type: 'layer/add',
      layer: {
        id,
        type: 'sticker',
        transform: { x: 0.5, y: 0.5, scale: 1, rotation: 0 },
        opacity: 1,
        blendMode: 'normal',
        data: {
          source: sticker.source,
          intrinsic: sticker.intrinsic ?? { width: 0, height: 0 },
        },
      },
    })
    select([id])
  }

  if (stickers.length === 0) {
    return (
      <View style={{ backgroundColor: theme.colors.background, padding: theme.spacing.md }}>
        <Text style={{ color: theme.colors.textMuted, textAlign: 'center', fontSize: theme.font.sizeSm }}>
          No stickers registered — pass `stickers` to {'<Editor>'}.
        </Text>
      </View>
    )
  }

  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={{ gap: theme.spacing.sm, padding: theme.spacing.md }}
      style={{ flexGrow: 0, backgroundColor: theme.colors.background }}
    >
      {stickers.map((sticker) => (
        <Pressable key={sticker.id} onPress={() => add(sticker)}>
          <Image
            source={sticker.source as never}
            style={{ width: 64, height: 64, borderRadius: theme.radii.sm, backgroundColor: theme.colors.surface }}
            resizeMode="contain"
          />
        </Pressable>
      ))}
    </ScrollView>
  )
}
