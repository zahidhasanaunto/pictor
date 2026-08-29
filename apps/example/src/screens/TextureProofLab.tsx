/**
 * M2D colour-frame proof. **Temporary — delete once recorded.**
 *
 * One `GL_TEXTURE_EXTERNAL_OES`, one `SurfaceTexture`, one `SkImage`, two
 * frames. It answers what the context probe could not: that the image Skia
 * returns actually *draws*, that it shows the newest frame after
 * `updateTexImage`, and that the second frame reaches the screen without any
 * image being recreated.
 *
 * The fixture is a quadrant grid with an asymmetric black bar rather than
 * anything smooth, because the failures this project has already hit — flat
 * green, stale content, a vertical flip — all read as "video" from a distance
 * and are obvious from four sampled pixels.
 */
import { AndroidVideoPlayer } from '@pictor/video-android'
import {
  Canvas,
  Group,
  Image as SkiaImage,
  Skia,
  type SkImage,
} from '@shopify/react-native-skia'
import React, { useCallback, useState } from 'react'
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { runOnJS, runOnUI, useDerivedValue, useSharedValue } from 'react-native-reanimated'

const GL_TEXTURE_EXTERNAL_OES = 0x8d65
const GL_RGBA8 = 0x8058
const SIZE = 256

export function TextureProofLab() {
  const image = useSharedValue<SkImage | null>(null)
  /** Texture-coordinate transform, as translate + scale taken from the 4×4. */
  const tx = useSharedValue(0)
  const ty = useSharedValue(0)
  const sx = useSharedValue(1)
  const sy = useSharedValue(1)
  const [lines, setLines] = useState<string[]>([])
  /** The one texture, for the whole proof. */
  const proofTextureId = useSharedValue(0)

  /**
   * The SurfaceTexture matrix, as a Skia transform.
   *
   * The 4×4 maps texture coordinates, so the visible region is
   * `[tx, tx+sx] × [ty, ty+sy]`. Mapping that region onto the full quad is
   * scale-then-translate in screen space; a negative `sy` is SurfaceTexture's
   * bottom-left origin and shows up as the flip.
   */
  /**
   * Crop and orientation from the SurfaceTexture matrix.
   *
   * Inlined rather than calling `textureTransform` from `@pictor/video-skia`:
   * a worklet-marked function imported across package boundaries is not linked
   * at the call site, and the screen dies with "undefined is not a function".
   * The shared helper carries the same arithmetic and its unit tests are what
   * pin the behaviour; this is a copy for the probe's sake.
   *
   * Span, not sign — Skia's top-left image space already accounts for
   * SurfaceTexture's bottom-left origin, so honouring the matrix's flip as well
   * mirrors the picture. Measured, not assumed.
   */
  const transform = useDerivedValue(() => {
    const spanX = Math.abs(sx.value) || 1
    const spanY = Math.abs(sy.value) || 1
    const minX = Math.min(tx.value, tx.value + sx.value)
    const minY = Math.min(ty.value, ty.value + sy.value)
    return [
      { translateX: (-minX * SIZE) / spanX },
      { translateY: (-minY * SIZE) / spanY },
      { scaleX: 1 / spanX },
      { scaleY: 1 / spanY },
    ]
  })

  const say = useCallback((line: string) => {
    console.log(`[TEXPROOF] ${line}`)
    setLines((previous) => [...previous, line])
  }, [])

  const run = useCallback(
    (variant: number) => {
      const proof = (globalThis as unknown as { __pictorTextureProof?: any })
        .__pictorTextureProof
      if (!proof) {
        say('__pictorTextureProof missing')
        return
      }

      runOnUI(() => {
        'worklet'
        // Puts Skia's context current on this thread — the same trick the
        // context probe verified, not an assumption.
        try {
          const warm = Skia.Surface.MakeOffscreen(SIZE, SIZE)
          warm?.getCanvas().clear(Skia.Color('black'))
          warm?.flush()
        } catch (e) {
          /* reported below through the proof's own fields */
        }

        let note = `frame ${variant}: `
        proof.paint(variant)
        const updated = proof.update()
        const m = proof.transform()
        // An affine texture matrix: columns 0 and 1 scale u and v, column 3
        // translates. A negative sy is the vertical flip that SurfaceTexture
        // uses for its bottom-left origin, and ignoring it is the classic way
        // to ship an upside-down picture that still looks like video.
        sx.value = m[0]
        sy.value = m[5]
        tx.value = m[12]
        ty.value = m[13]
        note += `update=${updated} matrix=[${m[0].toFixed(2)},${m[5].toFixed(
          2,
        )},${m[12].toFixed(2)},${m[13].toFixed(2)}]; `

        try {
          const existing = image.value
          const next = Skia.Image.MakeImageFromNativeTextureUnstable(
            {
              glTarget: GL_TEXTURE_EXTERNAL_OES,
              glID: proofTextureId.value,
              glFormat: GL_RGBA8,
              // Number, not boolean: JsiTextureInfo::fromValue reads this with
              // asNumber(), so `false` throws before Skia sees the texture.
              glProtected: 0,
            },
            SIZE,
            SIZE,
            false,
            existing ?? undefined,
          )
          const sameObject = existing !== null && next === existing
          image.value = next
          note += `wrapped=${next !== null} reusedSameSkImage=${sameObject}`
        } catch (e) {
          note += `wrap threw: ${String(e).slice(0, 120)}`
        }
        runOnJS(say)(note)
      })()
    },
    [image, proofTextureId, say, sx, sy, tx, ty],
  )

  const start = useCallback(() => {
    setLines([])
    if (!AndroidVideoPlayer.installTextureProof()) {
      say('install failed')
      return
    }
    const proof = (globalThis as unknown as { __pictorTextureProof?: any })
      .__pictorTextureProof
    runOnUI(() => {
      'worklet'
      const warm = Skia.Surface.MakeOffscreen(SIZE, SIZE)
      warm?.getCanvas().clear(Skia.Color('black'))
      warm?.flush()
      const made = proof.create(SIZE, SIZE)
      proofTextureId.value = made.textureId
      runOnJS(say)(
        `create ok=${made.ok} tex=${made.textureId} glError=0x${Number(
          made.glError,
        ).toString(16)}`,
      )
    })()
  }, [proofTextureId, say])

  const teardown = useCallback(() => {
    const proof = (globalThis as unknown as { __pictorTextureProof?: any })
      .__pictorTextureProof
    if (!proof) return
    runOnUI(() => {
      'worklet'
      // Stop drawing first, then release in order on this thread.
      image.value = null
      const deleted = proof.release()
      proofTextureId.value = 0
      runOnJS(say)(`released textureDeleted=${deleted}`)
    })()
  }, [image, proofTextureId, say])

  return (
    <ScrollView style={styles.root} contentContainerStyle={styles.content}>
      <Text style={styles.h1}>SurfaceTexture Colour-Frame Proof</Text>
      <View style={styles.stage}>
        <Canvas style={styles.canvas}>
          <Group transform={transform}>
            <SkiaImage image={image} x={0} y={0} width={SIZE} height={SIZE} fit="fill" />
          </Group>
        </Canvas>
      </View>
      <View style={styles.buttons}>
        <Btn label="1 create" onPress={start} />
        <Btn label="2 frame A" onPress={() => run(0)} />
        <Btn label="3 frame B" onPress={() => run(1)} />
        <Btn label="4 release" onPress={teardown} />
      </View>
      {lines.map((line, i) => (
        <Text key={i} style={styles.line}>
          {line}
        </Text>
      ))}
    </ScrollView>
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
  content: { padding: 14, paddingTop: 70 },
  h1: { color: '#fff', fontSize: 16, fontWeight: '700', marginBottom: 8 },
  stage: {
    width: SIZE,
    height: SIZE,
    backgroundColor: '#222',
    alignSelf: 'center',
    marginBottom: 10,
  },
  canvas: { width: SIZE, height: SIZE },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 8 },
  button: {
    backgroundColor: '#2f5d8c',
    borderRadius: 6,
    paddingVertical: 8,
    paddingHorizontal: 10,
  },
  buttonText: { color: '#fff', fontSize: 12 },
  line: { color: '#9c9', fontSize: 10, marginBottom: 6 },
})
