/**
 * Headless demo (CLAUDE.md definition of done): a minimal editor UI built
 * using ONLY @pictor-sdk/core hooks + <EditorCanvas/>. No @pictor-sdk/ui import —
 * proving the default UI is genuinely optional.
 */
import {
  createDocumentFromSource,
  POST_PROFILE,
  EditorProvider,
  useEditor,
  useLuts,
} from '@pictor-sdk/core'
import { lutsClassic } from '@pictor-sdk/luts-classic'
import { EditorCanvas } from '@pictor-sdk/skia'
import React, { useMemo, useState } from 'react'
import { Button, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { pickPhoto, type PickedPhoto } from '../samplePhoto'

function MyFilterStrip() {
  const { document, dispatch } = useEditor()
  const luts = useLuts()
  const imageId = document.layers[0]?.id
  if (!imageId) return null
  return (
    <ScrollView horizontal style={styles.strip} contentContainerStyle={styles.stripContent}>
      {luts.map((lut) => (
        <Pressable
          key={lut.id}
          style={styles.chip}
          onPress={() =>
            dispatch({
              type: 'layer/patchData',
              id: imageId,
              patch: { color: { lut: { id: lut.id, intensity: 1 } } },
            })
          }
        >
          <Text style={styles.chipText}>{lut.label}</Text>
        </Pressable>
      ))}
    </ScrollView>
  )
}

function MyTopBar() {
  const { canUndo, canRedo, dispatch } = useEditor()
  return (
    <View style={styles.bar}>
      <Button title="undo" disabled={!canUndo} onPress={() => dispatch({ type: 'history/undo' })} />
      <Button title="redo" disabled={!canRedo} onPress={() => dispatch({ type: 'history/redo' })} />
    </View>
  )
}

export function Headless() {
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
      <View style={styles.root}>
        <MyTopBar />
        <EditorCanvas style={styles.canvas} />
        <MyFilterStrip />
      </View>
    </EditorProvider>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: '#000' },
  canvas: { flex: 1 },
  bar: { flexDirection: 'row', justifyContent: 'center', gap: 12 },
  strip: { flexGrow: 0 },
  stripContent: { gap: 8, padding: 12 },
  chip: { backgroundColor: '#1a1a1a', paddingHorizontal: 14, paddingVertical: 10, borderRadius: 8 },
  chipText: { color: '#fff' },
})
