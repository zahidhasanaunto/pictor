/**
 * One-clip Media3 proof.
 *
 * ExoPlayer decodes into the persistent `SurfaceTexture`; the UI runtime pulls
 * each frame into one external texture and one `SkImage`; Skia composes. This
 * screen sends controls and reads a throttled snapshot — that is all the JS
 * involvement there is, and none of it is per frame.
 *
 * The transform and texture description come from `useExternalTexture` in
 * `@pictor/video-skia`. They are deliberately *not* reimplemented here: a
 * worklet-marked helper imported across a package boundary is not linked at the
 * call site, and the answer to that is a hook whose worklet is compiled inside
 * the package, not a copy of its arithmetic.
 */
import { AndroidVideoPlayer, Media3, type Media3State } from '@pictor/video-android'
import { useExternalTexture, type ExternalTextureSurface } from '@pictor/video-skia'
import { Canvas, Group, Image as SkiaImage } from '@shopify/react-native-skia'
import React, { useCallback, useEffect, useState } from 'react'
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { runOnUI, useSharedValue } from 'react-native-reanimated'

const SHORT = 'android.resource://dev.pictor.example/raw/clipa'
const LONG = 'android.resource://dev.pictor.example/raw/cliplong'
const SEC = 1_000_000
const STAGE = { width: 236, height: 420 }
/** The decoded size. The clip fixtures are portrait 1080×1920. */
const FRAME = { width: 1080, height: 1920 }

export function Media3Lab() {
  const [surface, setSurface] = useState<ExternalTextureSurface | undefined>(undefined)
  const [state, setState] = useState<Media3State | null>(null)
  const [status, setStatus] = useState('idle')
  const textureId = useSharedValue(0)

  const { image, transform, timestampUs, frames } = useExternalTexture(surface, {
    width: FRAME.width,
    height: FRAME.height,
    displayWidth: STAGE.width,
    displayHeight: STAGE.height,
  })

  /** Create the texture once, on the runtime whose GL context owns it. */
  const createSurface = useCallback(() => {
    if (!AndroidVideoPlayer.installVideoSurface()) {
      setStatus('installVideoSurface failed')
      return
    }
    const published = (globalThis as unknown as { __pictorVideoSurface?: ExternalTextureSurface })
      .__pictorVideoSurface
    if (!published) {
      setStatus('__pictorVideoSurface missing')
      return
    }
    runOnUI(() => {
      'worklet'
      // Skia's context has to be current before the texture is made; a GPU
      // call on this thread is what puts it there.
      const created = (published as unknown as {
        create: (w: number, h: number) => { textureId: number; ok: boolean }
      }).create(FRAME.width, FRAME.height)
      textureId.value = created.textureId
    })()
    setSurface(published)
    setStatus('surface created')
  }, [textureId])

  const prepare = useCallback((uri: string) => {
    setStatus(Media3.prepare(uri) ? 'prepared' : `prepare failed: ${Media3.state().error}`)
  }, [])

  // Throttled. Never on the frame path.
  useEffect(() => {
    const id = setInterval(() => setState(Media3.state()), 250)
    return () => clearInterval(id)
  }, [])

  useEffect(() => () => Media3.release(), [])

  const ms = (us: number) => (us / SEC).toFixed(3)

  return (
    <ScrollView style={styles.root} contentContainerStyle={styles.content}>
      <Text style={styles.h1}>Media3 One-Clip Proof</Text>
      <View style={styles.stage}>
        <Canvas style={styles.canvas}>
          <Group transform={transform}>
            <SkiaImage
              image={image}
              x={0}
              y={0}
              width={STAGE.width}
              height={STAGE.height}
              fit="fill"
            />
          </Group>
        </Canvas>
      </View>

      <View style={styles.buttons}>
        <Btn label="surface" onPress={createSurface} />
        <Btn label="10s" onPress={() => prepare(SHORT)} />
        <Btn label="5min" onPress={() => prepare(LONG)} />
        <Btn label="play" onPress={() => Media3.play()} />
        <Btn label="pause" onPress={() => Media3.pause()} />
        <Btn label="release" onPress={() => Media3.release()} />
      </View>
      <View style={styles.buttons}>
        <Btn label="seek 0" onPress={() => Media3.seek(0)} />
        <Btn label="seek 5s" onPress={() => Media3.seek(5 * SEC)} />
        <Btn label="1x" onPress={() => Media3.setRate(1)} />
        <Btn label="0.5x" onPress={() => Media3.setRate(0.5)} />
        <Btn label="2x" onPress={() => Media3.setRate(2)} />
      </View>

      <Text style={styles.status}>{status}</Text>
      <Row label="position" value={state ? `${ms(state.positionUs)}s` : '-'} />
      <Row label="duration" value={state ? `${ms(state.durationUs)}s` : '-'} />
      <Row
        label="playing / ready / buffering"
        value={state ? `${state.playing} / ${state.ready} / ${state.buffering}` : '-'}
      />
      <Row label="rate" value={state ? `${state.rate}` : '-'} />
      <Row label="video size" value={state ? `${state.width}x${state.height}` : '-'} />
      <Row label="frames pulled" value={`${frames.value}`} />
      <Row label="frame pts" value={`${ms(timestampUs.value)}s`} />
      <Row label="texture id" value={`${textureId.value}`} />
      <Row label="error" value={state?.error || '—'} />
    </ScrollView>
  )
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text style={styles.rowValue}>{value}</Text>
    </View>
  )
}

function Btn({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} style={styles.button}>
      <Text style={styles.buttonText}>{label}</Text>
    </Pressable>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000' },
  content: { padding: 12, paddingTop: 70, paddingBottom: 40 },
  h1: { color: '#fff', fontSize: 16, fontWeight: '700', marginBottom: 8 },
  stage: {
    width: STAGE.width,
    height: STAGE.height,
    backgroundColor: '#111',
    alignSelf: 'center',
    marginBottom: 8,
  },
  canvas: { width: STAGE.width, height: STAGE.height },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: 5, marginBottom: 5 },
  button: {
    backgroundColor: '#1e1e1e',
    borderRadius: 6,
    paddingVertical: 6,
    paddingHorizontal: 9,
  },
  buttonText: { color: '#fff', fontSize: 11 },
  status: { color: '#7c7', fontSize: 11, marginVertical: 6 },
  row: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 2 },
  rowLabel: { color: '#aaa', fontSize: 11 },
  rowValue: { color: '#fff', fontSize: 11, fontVariant: ['tabular-nums'] },
})
