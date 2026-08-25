import { STORY_PROFILE, type EditorPlugin } from '@pictor/core'
import { lutsClassic } from '@pictor/luts-classic'
import { Editor, LayersPanel, type StickerAsset } from '@pictor/ui'
import React, { useState } from 'react'
import { Alert, Button, Image, StyleSheet, View } from 'react-native'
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

// demo sticker catalog (remote placeholders — hosts ship their own)
const STICKERS: StickerAsset[] = [
  { id: 's1', source: { uri: 'https://picsum.photos/seed/pictor1/300' } },
  { id: 's2', source: { uri: 'https://picsum.photos/seed/pictor2/300' } },
  { id: 's3', source: { uri: 'https://picsum.photos/seed/pictor3/300' } },
]

// a plugin-registered tool: proves custom tools slot into the rail
const layersTool: EditorPlugin = {
  id: 'example.layers',
  tools: [{ id: 'example.layers', label: 'Layers', Panel: LayersPanel }],
}

const STORY_WITH_LAYERS = {
  ...STORY_PROFILE,
  tools: [...STORY_PROFILE.tools, 'example.layers'],
}

/** Story canvas: text, drawing brushes, stickers, layouts, z-order. */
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
