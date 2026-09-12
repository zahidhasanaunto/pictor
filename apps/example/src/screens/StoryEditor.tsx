import { STORY_PROFILE } from '@pictor-sdk/core'
import { lutsClassic } from '@pictor-sdk/luts-classic'
import { Editor, type StickerAsset } from '@pictor-sdk/ui'
import React, { useState } from 'react'
import { Alert, Button, Image, StyleSheet, Text, TextInput, View } from 'react-native'
import { demoFonts } from '../demoFonts'
import { DEMO_STICKERS } from '../demoStickers'
import { pickImages, pickPhoto, type PickedPhoto } from '../samplePhoto'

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
 * - **Text** — tapping Text opens a full-screen composer over the canvas:
 *   multiline entry with the native caret and selection handles, live font,
 *   size, colour, alignment and background controls, and Cancel / Done as one
 *   undo entry. Selecting an existing text layer and tapping Text edits that
 *   same layer. Replace the whole thing with `slots={{ TextComposer: Mine }}`
 *   — it is built on `useTextSession()`, which your version can use too.
 * - Text, Draw, Sticker, Filter, Adjust, Layout and Layers tools, undo/redo in
 *   the TopBar, and JPEG export.
 *
 * Only three things are genuinely the host's job, and all of them live in this
 * app: acquiring the photo (`../samplePhoto`, which also normalizes it for the
 * decoder), supplying the font catalog (`../demoFonts`) and deciding what to do
 * with the exported bytes. Note what is *not* here: no keyboard listeners, no
 * text-session controller, no history batching, no layer creation rules, no
 * gesture routing and no normalized size maths — all of that is library code.
 *
 * The URL field demonstrates the other supported acquisition route: a remote
 * source whose dimensions the host does not know. It passes `0 x 0`, and the
 * editor takes the real size from the decoded image, so the fit, the bounds and
 * the gestures are correct without the host measuring anything.
 *
 * Consumers replace any part of the UI through `slots`, or build their own on
 * the same public hooks — see the Headless screen.
 */
export function StoryEditor() {
  const [photo, setPhoto] = useState<PickedPhoto | null>(null)
  const [result, setResult] = useState<string | null>(null)
  const [url, setUrl] = useState('')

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
        <Text style={styles.hint}>or load a remote image, size unknown</Text>
        <View style={styles.urlRow}>
          <TextInput
            style={styles.url}
            value={url}
            onChangeText={setUrl}
            placeholder="https://example.com/photo.jpg"
            placeholderTextColor="#666"
            autoCapitalize="none"
            autoCorrect={false}
            inputMode="url"
            accessibilityLabel="Image URL"
          />
          <Button
            title="Load"
            // A remote source has no dimensions until it decodes, so the host
            // has nothing to declare. 0 x 0 is the honest answer.
            onPress={() => url.trim() && setPhoto({ uri: url.trim(), width: 0, height: 0 })}
          />
        </View>
      </View>
    )
  }

  return (
    <Editor
      profile={STORY_PROFILE}
      plugins={[lutsClassic, demoFonts]}
      source={{ uri: photo.uri }}
      intrinsic={{ width: photo.width, height: photo.height }}
      stickers={STICKERS}
      // Acquisition only. The host owns the picker, its permissions and the
      // HEIC/HEIF normalization; the library owns placement, layer
      // construction, history and gestures. Cancelling returns null, which the
      // library treats as "add nothing".
      requestImages={async () => {
        const picked = await pickImages()
        return picked?.map((p) => ({
          source: { uri: p.uri },
          intrinsic: { width: p.width, height: p.height },
        })) ?? null
      }}
      onCancel={() => setPhoto(null)}
      // asset-load failures and export failures both arrive here
      onError={(e) => Alert.alert('Editor error', String(e))}
      onExport={(bytes) => setResult(`data:image/jpeg;base64,${toBase64(bytes)}`)}
    />
  )
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: '#000' },
  hint: { color: '#777', fontSize: 13, marginTop: 24, marginBottom: 8 },
  urlRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 24 },
  url: {
    flex: 1,
    color: '#fff',
    backgroundColor: '#1c1c1e',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    fontSize: 15,
  },
  result: { width: '80%', aspectRatio: 9 / 16, resizeMode: 'contain', marginBottom: 16 },
})
