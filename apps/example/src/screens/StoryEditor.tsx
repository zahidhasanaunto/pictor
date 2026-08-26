import { STORY_PROFILE } from '@pictor/core'
import { lutsClassic } from '@pictor/luts-classic'
import { Editor, type StickerAsset } from '@pictor/ui'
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

/**
 * Story canvas: base photo, text, drawing brushes, stickers, layouts, z-order.
 *
 * This screen is the worked example. Note what is *not* here: no gesture maths,
 * no geometry, no rendering and no history handling. All of it arrives with
 * `<Editor profile={STORY_PROFILE}>`, which composes:
 *
 * - **Media** — the base photo tool. It starts fitted to the canvas width, and
 *   drag / focal-pinch / twist / double-tap reposition it inside rotation-aware
 *   bounds. Where the photo does not cover the canvas, the renderer fills the
 *   rest with a blurred copy of the same photo, so the export matches. Cancel
 *   restores the photo exactly; Done records the whole session as one undo step.
 *   Configured by `STORY_PROFILE.interaction.media`.
 * - **Overlays** — grab any text or sticker directly and pan / focal-pinch /
 *   rotate it, with centre guides, right-angle snapping and a drag-to-delete
 *   target. Configured by `STORY_PROFILE.interaction.layers`.
 * - Text, Draw, Sticker, Filter, Adjust, Layout and Layers tools, undo/redo in
 *   the TopBar, and JPEG export.
 *
 * Only two things are genuinely the host's job, and both live in this app:
 * acquiring the photo (`../samplePhoto`, which also normalizes it for the
 * decoder) and deciding what to do with the exported bytes.
 *
 * Consumers replace any part of the UI through `slots`, or build their own on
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
      profile={STORY_PROFILE}
      plugins={[lutsClassic]}
      source={{ uri: photo.uri }}
      intrinsic={{ width: photo.width, height: photo.height }}
      stickers={STICKERS}
      onCancel={() => setPhoto(null)}
      // asset-load failures and export failures both arrive here
      onError={(e) => Alert.alert('Editor error', String(e))}
      onExport={(bytes) => setResult(`data:image/jpeg;base64,${toBase64(bytes)}`)}
    />
  )
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: '#000' },
  result: { width: '80%', aspectRatio: 9 / 16, resizeMode: 'contain', marginBottom: 16 },
})
