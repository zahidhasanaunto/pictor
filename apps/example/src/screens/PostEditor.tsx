import { POST_PROFILE } from '@pictor-sdk/core'
import { lutsClassic } from '@pictor-sdk/luts-classic'
import { Editor } from '@pictor-sdk/ui'
import React, { useState } from 'react'
import { Alert, Button, Image, StyleSheet, View } from 'react-native'
import { pickPhoto, type PickedPhoto } from '../samplePhoto'
import { fixtureDataUri, FIXTURE_HEIGHT, FIXTURE_WIDTH } from '../pipelineFixture'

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
 * The full IG-style post edit flow: pick photo → filter/adjust/crop →
 * export JPEG at document resolution → review the exported image.
 */
export function PostEditor() {
  const [photo, setPhoto] = useState<PickedPhoto | null>(null)
  const [result, setResult] = useState<string | null>(null)

  if (result) {
    return (
      <View style={styles.center}>
        <Image source={{ uri: result }} style={styles.result} />
        <Button title="Edit another" onPress={() => { setResult(null); setPhoto(null) }} />
      </View>
    )
  }

  if (!photo) {
    return (
      <View style={styles.center}>
        <Button title="Pick a photo" onPress={async () => setPhoto(await pickPhoto())} />
        {/* Device verification must not depend on the system photo picker,
            which goes into a state where it silently refuses to open. The
            generated fixture is deterministic and always available — the same
            reason the Pipeline Check builds its own image. */}
        <Button
          title="Use test fixture"
          onPress={() =>
            setPhoto({ uri: fixtureDataUri(), width: FIXTURE_WIDTH, height: FIXTURE_HEIGHT })
          }
        />
      </View>
    )
  }

  return (
    <Editor
      profile={POST_PROFILE}
      plugins={[lutsClassic]}
      source={{ uri: photo.uri }}
      intrinsic={{ width: photo.width, height: photo.height }}
      onCancel={() => setPhoto(null)}
      // asset-load failures and export failures both arrive here
      onError={(e) => Alert.alert('Editor error', String(e))}
      onExport={(bytes) => setResult(`data:image/jpeg;base64,${toBase64(bytes)}`)}
    />
  )
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: '#000' },
  result: { width: '90%', aspectRatio: 0.8, resizeMode: 'contain', marginBottom: 16 },
})
