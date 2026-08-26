import { STORY_PROFILE, type EditorPlugin } from '@pictor/core'
import { lutsClassic } from '@pictor/luts-classic'
import { Editor, LayersPanel, type StickerAsset } from '@pictor/ui'
import React, { useState } from 'react'
import { Alert, Button, Image, StyleSheet, View } from 'react-native'
import { DEMO_STICKERS } from '../demoStickers'
import { pickPhoto, type PickedPhoto } from '../samplePhoto'

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
function toBase64(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]!
    const b = bytes[i + 1]
    const c = bytes[i + 2]
    out += B64[a >> 2]! + B64[((a & 3) << 4) | ((b ?? 0) >> 4)]!
    out += b === undefined ? '=' : B64[((b & 15) << 2) | ((c ?? 0) >> 6)]!
    out += c === undefined ? '=' : B64[c & 63]!
  }
  return out
}

// Hosts ship their own sticker catalog; these are original Pictor demo
// badges, inlined so the example needs no network.
const STICKERS: StickerAsset[] = DEMO_STICKERS

// a plugin-registered tool: proves custom tools slot into the rail
const layersTool: EditorPlugin = {
  id: 'example.layers',
  tools: [{ id: 'example.layers', label: 'Layers', Panel: LayersPanel }],
}

const STORY_WITH_LAYERS = {
  ...STORY_PROFILE,
  tools: [...STORY_PROFILE.tools, 'example.layers'],
}

/**
 * Story canvas: text, drawing brushes, stickers, layouts, z-order.
 *
 * This screen is the worked example for the Story interaction layer. Nothing
 * about the interaction lives here — `<Editor profile={STORY_PROFILE}>` brings
 * the whole thing:
 *
 * - grab any layer directly and pan / focal-pinch / rotate it
 * - centre guides and right-angle snapping, configured through
 *   `STORY_PROFILE.interaction.layers`
 * - a drag-to-delete target that only deletes on release over it
 * - one undo entry per completed gesture (TopBar undo/redo)
 *
 * Consumers replace any part of it through `slots`, or build their own UI on
 * the same public hooks — see the Headless screen.
 */
export function StoryEditor() {
  const [photo, setPhoto] = useState<PickedPhoto | null>(null)
  const [result, setResult] = useState<string | null>(null)

  if (result) {
    return (
      <View style={styles.center}>
        <Image source={{ uri: result }} style={styles.result} />
        <Button title="New story" onPress={() => { setResult(null); setPhoto(null) }} />
      </View>
    )
  }

  if (!photo) {
    return (
      <View style={styles.center}>
        <Button title="Pick a photo" onPress={async () => setPhoto(await pickPhoto())} />
      </View>
    )
  }

  return (
    <Editor
      profile={STORY_WITH_LAYERS}
      plugins={[lutsClassic, layersTool]}
      source={{ uri: photo.uri }}
      intrinsic={{ width: photo.width, height: photo.height }}
      stickers={STICKERS}
      onCancel={() => setPhoto(null)}
      onError={(e) => Alert.alert('Export failed', String(e))}
      onExport={(bytes) => setResult(`data:image/jpeg;base64,${toBase64(bytes)}`)}
    />
  )
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: '#000' },
  result: { width: '80%', aspectRatio: 9 / 16, resizeMode: 'contain', marginBottom: 16 },
})
