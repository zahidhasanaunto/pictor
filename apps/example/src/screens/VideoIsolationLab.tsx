/**
 * Factorial isolation of the native-heap slope.
 *
 * Eight conditions that differ in exactly one thing each, run against the same
 * mounted layout and the same prepared-and-paused pipeline, so the only
 * variable is what the UI runtime does per frame. Three earlier hypotheses were
 * refuted one at a time by rebuilding between them; this runs the whole
 * factorial from one build instead.
 *
 * Every condition holds the stage at a fixed size whether or not it mounts a
 * canvas. A container that collapses without its child moves every control on
 * the screen, and an earlier run measured an idle app that way — a flat heap
 * and a dead pipeline are indistinguishable.
 *
 * Results go to logcat under [ISO], because reading them back off screenshots
 * is the slowest and least reliable part of a device run.
 */
import {
  AndroidVideoPlayer,
  getVideoController,
  type VideoController,
} from '@pictor/video-android'
import { Canvas, Image as SkiaImage, Rect, Skia, type SkImage } from '@shopify/react-native-skia'
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { useFrameCallback, useSharedValue, type SharedValue } from 'react-native-reanimated'

const SHORT = 'android.resource://dev.pictor.example/raw/clipa'
/** Long enough that a 45 s window is all steady-state decoding, not end-of-stream. */
const LONG = 'android.resource://dev.pictor.example/raw/cliplong'
const STAGE = { width: 236, height: 420 }

/**
 * The conditions, in increasing order of what the frame path touches.
 *
 * Each is a superset of the previous one where that is possible, so a slope
 * that appears at step N attributes to what step N added.
 */
const MODES = [
  'off',
  '1 canvas only',
  '2 callback only',
  '3 callback+canvas',
  '4 captured',
  '5 props read',
  '6 methods called',
  '7 one image held',
  '8 full paused',
  '9 cached images',
] as const

type Mode = (typeof MODES)[number]

interface StageProps {
  controller: VideoController | undefined
  ticks: SharedValue<number>
  note: SharedValue<string>
}

/** Fixed-size frame for every condition, mounted or not. */
function Frame({ children }: { children?: React.ReactNode }) {
  return <View style={styles.stage}>{children}</View>
}

/** A canvas that draws, but never changes. No frame callback at all. */
function StaticCanvas() {
  return (
    <Canvas style={styles.canvas}>
      <Rect x={0} y={0} width={STAGE.width} height={STAGE.height} color="#1d3f66" />
    </Canvas>
  )
}

function ModeOff() {
  return <Frame />
}

function ModeCanvasOnly() {
  return (
    <Frame>
      <StaticCanvas />
    </Frame>
  )
}

function ModeCallbackOnly({ ticks }: StageProps) {
  useFrameCallback(() => {
    'worklet'
    ticks.value += 1
  }, true)
  return <Frame />
}

function ModeCallbackCanvas({ ticks }: StageProps) {
  useFrameCallback(() => {
    'worklet'
    ticks.value += 1
  }, true)
  return (
    <Frame>
      <StaticCanvas />
    </Frame>
  )
}

/** The host object is in the closure, and is never touched. */
function ModeCaptured({ controller, ticks }: StageProps) {
  useFrameCallback(() => {
    'worklet'
    ticks.value += 1
    if (controller === undefined) return
  }, true)
  return (
    <Frame>
      <StaticCanvas />
    </Frame>
  )
}

/** Property resolution only: each read manufactures a host function. */
function ModePropsRead({ controller, ticks }: StageProps) {
  useFrameCallback(() => {
    'worklet'
    ticks.value += 1
    if (!controller) return
    if (!controller.mediaTimeUs) return
    if (!controller.select) return
  }, true)
  return (
    <Frame>
      <StaticCanvas />
    </Frame>
  )
}

/** Resolution plus invocation, with no Skia work at all. */
function ModeMethodsCalled({ controller, ticks }: StageProps) {
  useFrameCallback(() => {
    'worklet'
    ticks.value += 1
    if (!controller) return
    const picked = controller.select(controller.mediaTimeUs())
    if (picked >= 0) controller.retire(picked)
  }, true)
  return (
    <Frame>
      <StaticCanvas />
    </Frame>
  )
}

/**
 * One imported native-buffer image, created once and held.
 *
 * Separates the cost of *retaining* an imported image from the cost of
 * importing one per frame.
 */
function ModeOneImageHeld({ controller, ticks, note }: StageProps) {
  const image = useSharedValue<SkImage | null>(null)
  useFrameCallback(() => {
    'worklet'
    ticks.value += 1
    if (!controller) return
    if (image.value) return // already holding one; do nothing further
    const picked = controller.select(controller.mediaTimeUs())
    if (picked < 0) return
    image.value = Skia.Image.MakeImageFromNativeBuffer(controller.selectedPointer())
    note.value = 'holding one image'
  }, true)
  return (
    <Frame>
      <Canvas style={styles.canvas}>
        <SkiaImage image={image} x={0} y={0} width={STAGE.width} height={STAGE.height} fit="contain" />
      </Canvas>
    </Frame>
  )
}

/** The real presentation path, exercised while paused. */
function ModeFullPaused({ controller, ticks }: StageProps) {
  const image = useSharedValue<SkImage | null>(null)
  const slot = useSharedValue(-1)
  useFrameCallback(() => {
    'worklet'
    ticks.value += 1
    if (!controller) return
    const picked = controller.select(controller.mediaTimeUs())
    if (picked < 0) return
    const next = Skia.Image.MakeImageFromNativeBuffer(controller.selectedPointer())
    const previousImage = image.value
    const previousSlot = slot.value
    image.value = next
    slot.value = picked
    if (previousImage) previousImage.dispose()
    if (previousSlot >= 0) controller.retire(previousSlot)
  }, true)
  return (
    <Frame>
      <Canvas style={styles.canvas}>
        <SkiaImage image={image} x={0} y={0} width={STAGE.width} height={STAGE.height} fit="contain" />
      </Canvas>
    </Frame>
  )
}

/**
 * The full path, but importing each native buffer's image only once.
 *
 * The reader recycles a small fixed pool of `AHardwareBuffer`s, so keying by
 * pointer bounds the number of imports at the pool size instead of one per
 * frame. Nothing is disposed while playing: condition 7 showed that holding an
 * imported image costs nothing, and it is the import that allocates.
 */
function ModeCachedImages({ controller, ticks, note }: StageProps) {
  const image = useSharedValue<SkImage | null>(null)
  const slot = useSharedValue(-1)
  // Captured once when the worklet is registered, then owned by the UI runtime
  // and mutated across ticks.
  const cache: Record<string, SkImage> = {}
  useFrameCallback(() => {
    'worklet'
    ticks.value += 1
    if (!controller) return
    const picked = controller.select(controller.mediaTimeUs())
    if (picked < 0) return
    const key = String(controller.selectedPointer())
    let img = cache[key]
    if (!img) {
      img = Skia.Image.MakeImageFromNativeBuffer(controller.selectedPointer())
      cache[key] = img
      note.value = `imports=${Object.keys(cache).length}`
    }
    const previousSlot = slot.value
    image.value = img
    slot.value = picked
    if (previousSlot >= 0 && previousSlot !== picked) controller.retire(previousSlot)
  }, true)
  return (
    <Frame>
      <Canvas style={styles.canvas}>
        <SkiaImage image={image} x={0} y={0} width={STAGE.width} height={STAGE.height} fit="contain" />
      </Canvas>
    </Frame>
  )
}

const STAGES: Record<Mode, React.ComponentType<StageProps>> = {
  off: ModeOff,
  '1 canvas only': ModeCanvasOnly,
  '2 callback only': ModeCallbackOnly,
  '3 callback+canvas': ModeCallbackCanvas,
  '4 captured': ModeCaptured,
  '5 props read': ModePropsRead,
  '6 methods called': ModeMethodsCalled,
  '7 one image held': ModeOneImageHeld,
  '8 full paused': ModeFullPaused,
  '9 cached images': ModeCachedImages,
}

export function VideoIsolationLab() {
  const player = useRef<AndroidVideoPlayer | null>(null)
  const [controller, setController] = useState<VideoController | undefined>(undefined)
  const [mode, setMode] = useState<Mode>('off')
  const [status, setStatus] = useState('idle')
  const [heap, setHeap] = useState(0)
  const ticks = useSharedValue(0)
  const note = useSharedValue('')

  const teardown = useCallback(() => {
    setController(undefined)
    player.current?.release()
    player.current = null
  }, [])

  useEffect(() => teardown, [teardown])

  /**
   * Identical starting state for every condition: prepared, briefly played so
   * the ring has frames to select, then paused.
   */
  const arm = useCallback(
    (uri: string) => {
    try {
      teardown()
      const p = AndroidVideoPlayer.prepare(uri)
      player.current = p
      if (!p.installController()) {
        setStatus('controller install failed')
        return
      }
      setController(getVideoController())
      p.play()
      setTimeout(() => {
        player.current?.pause()
        setStatus('armed: prepared, primed, paused')
      }, 1500)
      setStatus('arming')
    } catch (error) {
      setStatus(`arm failed: ${String(error).slice(0, 140)}`)
    }
    },
    [teardown],
  )

  // One line a second, so the slope is read off logcat rather than screenshots.
  useEffect(() => {
    const id = setInterval(() => {
      const st = player.current?.stats()
      const bytes = st?.nativeHeapBytes ?? 0
      setHeap(bytes)
      console.log(
        `[ISO] mode=${mode} heapKb=${Math.round(bytes / 1024)} ticks=${ticks.value}` +
          ` decoded=${st?.decoded ?? 0} held=${st?.heldCount ?? 0} ${note.value}`,
      )
    }, 1000)
    return () => clearInterval(id)
  }, [mode, ticks, note])

  const Stage = STAGES[mode]

  return (
    <ScrollView style={styles.root} contentContainerStyle={styles.content}>
      <Text style={styles.h1}>Video Isolation Lab</Text>
      <Stage controller={controller} ticks={ticks} note={note} />

      <View style={styles.buttons}>
        <Btn label="arm" onPress={() => arm(SHORT)} />
        <Btn label="arm long" onPress={() => arm(LONG)} />
        <Btn label="release" onPress={teardown} />
        <Btn
          label="play"
          onPress={() => {
            player.current?.play()
            setStatus('playing')
          }}
        />
        <Btn
          label="pause"
          onPress={() => {
            player.current?.pause()
            setStatus('paused')
          }}
        />
        <Btn
          label="zero ticks"
          onPress={() => {
            ticks.value = 0
            note.value = ''
          }}
        />
      </View>
      <View style={styles.buttons}>
        {MODES.map((m) => (
          <Btn key={m} label={m} onPress={() => setMode(m)} active={m === mode} />
        ))}
      </View>

      <Text style={styles.status}>{status}</Text>
      <Text style={styles.status}>
        mode {mode} · heap {(heap / (1024 * 1024)).toFixed(0)} MB
      </Text>
    </ScrollView>
  )
}

function Btn({
  label,
  onPress,
  active,
}: {
  label: string
  onPress: () => void
  active?: boolean
}) {
  return (
    <Pressable onPress={onPress} style={[styles.button, active && styles.buttonActive]}>
      <Text style={styles.buttonText}>{label}</Text>
    </Pressable>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000' },
  content: { padding: 14, paddingTop: 70 },
  h1: { color: '#fff', fontSize: 18, fontWeight: '700', marginBottom: 8 },
  // Fixed, so swapping conditions never moves a control.
  stage: {
    alignItems: 'center',
    justifyContent: 'center',
    height: STAGE.height,
    backgroundColor: '#111',
    marginBottom: 8,
  },
  canvas: { width: STAGE.width, height: STAGE.height },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: 5, marginBottom: 5 },
  button: { backgroundColor: '#1e1e1e', borderRadius: 6, paddingVertical: 6, paddingHorizontal: 9 },
  buttonActive: { backgroundColor: '#2f5d8c' },
  buttonText: { color: '#fff', fontSize: 11 },
  status: { color: '#7c7', fontSize: 11, marginVertical: 4 },
})
