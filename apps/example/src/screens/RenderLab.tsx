import {
  createDocumentFromSource,
  EditorProvider,
  POST_PROFILE,
  useEditor,
  useLuts,
} from '@pictor-sdk/core'
import { lutsClassic } from '@pictor-sdk/luts-classic'
import { EditorCanvas } from '@pictor-sdk/skia'
import { EditorGestures } from '@pictor-sdk/ui'
import React, { useMemo, useState } from 'react'
import { Button, Image, ScrollView, StyleSheet, Text, View } from 'react-native'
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

/**
 * Render Lab (IMPLEMENTATION Phase 2 manual check): the same document
 * rendered at two different preview scales plus a 4× export drawn back as an
 * RN <Image>. Downsampled, all three must look identical — proof of the
 * single render path.
 */
function Controls() {
  const { document, dispatch } = useEditor()
  const luts = useLuts()
  const imageId = document.layers[0]?.id
  const [exported, setExported] = useState<string | null>(null)
  const { export: exportDoc } = useEditor()

  if (!imageId) return null
  return (
    <View>
      <View style={styles.row}>
        {luts.slice(0, 4).map((lut) => (
          <Button
            key={lut.id}
            title={lut.label}
            onPress={() =>
              dispatch({
                type: 'layer/patchData',
                id: imageId,
                patch: { color: { lut: { id: lut.id, intensity: 1 } } },
              })
            }
          />
        ))}
        <Button
          title="+contrast"
          onPress={() =>
            dispatch({
              type: 'layer/patchData',
              id: imageId,
              patch: { color: { adjustments: { contrast: 0.5, vignette: 0.6 } } },
            })
          }
        />
      </View>
      <Button
        title="Export 4× and show (must match previews)"
        onPress={async () => {
          const bytes = await exportDoc({ format: 'png', scale: 4, maxDimension: 4096 })
          setExported(`data:image/png;base64,${toBase64(bytes)}`)
        }}
      />
      {exported ? <Image source={{ uri: exported }} style={styles.exported} /> : null}
    </View>
  )
}

export function RenderLab() {
  const [photo, setPhoto] = useState<PickedPhoto | null>(null)
  const initialDocument = useMemo(
    () =>
      photo
        ? createDocumentFromSource(
            POST_PROFILE,
            { uri: photo.uri },
            { width: photo.width, height: photo.height },
          )
        : null,
    [photo],
  )

  if (!initialDocument) {
    return (
      <View style={styles.center}>
        <Button title="Pick a photo" onPress={async () => setPhoto(await pickPhoto())} />
      </View>
    )
  }

  return (
    <EditorProvider profile={POST_PROFILE} plugins={[lutsClassic]} initialDocument={initialDocument}>
      <ScrollView style={styles.root}>
        <Text style={styles.label}>Preview A (large — tap to select, drag/pinch/rotate)</Text>
        <EditorCanvas style={styles.large}>
          <EditorGestures />
        </EditorCanvas>
        <Text style={styles.label}>Preview B (small — same doc, smaller scale)</Text>
        <EditorCanvas style={styles.small} />
        <Controls />
      </ScrollView>
    </EditorProvider>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: '#000' },
  label: { color: '#888', margin: 8 },
  large: { height: 420 },
  small: { height: 180 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 4, margin: 8 },
  exported: { width: '100%', aspectRatio: 0.8, resizeMode: 'contain' },
})
