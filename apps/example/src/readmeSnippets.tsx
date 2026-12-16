/**
 * The README code examples, kept compiling as typechecked snippets
 * (IMPLEMENTATION Phase 5). If the README drifts from the API, this file
 * breaks the typecheck.
 */
import {
  EditorProvider,
  POST_PROFILE as CORE_POST_PROFILE,
  useEditor,
  useLuts,
  type EditorPlugin,
  type EditorProfile,
  type LutDefinition,
} from '@pictor-sdk/core'
import {
  createVideoClip,
  createVideoHistory,
  createVideoProject,
  secondsToMicros,
  serializeVideo,
} from '@pictor-sdk/video-core'
import { lutsClassic } from '@pictor-sdk/luts-classic'
import * as ImagePicker from 'expo-image-picker'
import { EditorCanvas } from '@pictor-sdk/skia'
import { Editor, POST_PROFILE } from '@pictor-sdk/ui'
import React from 'react'
import { Pressable, Text } from 'react-native'

// ── Quick start — batteries included ────────────────────────────────
export function EditScreen({
  photoUri,
  onDone,
}: {
  photoUri: string
  onDone: (bytes: Uint8Array) => void
}) {
  return (
    <Editor
      profile={POST_PROFILE}
      plugins={[lutsClassic]}
      source={{ uri: photoUri }}
      onExport={async (bytes) => onDone(bytes)}
    />
  )
}

// ── Quick start — headless (your UI) ────────────────────────────────
function Thumb({ lut, onPress }: { lut: LutDefinition; onPress: () => void }) {
  return (
    <Pressable onPress={onPress}>
      <Text>{lut.label}</Text>
    </Pressable>
  )
}

function MyFilterStrip() {
  const { document, dispatch } = useEditor()
  const luts = useLuts()
  const imageId = document.layers[0]!.id
  return luts.map((lut) => (
    <Thumb
      key={lut.id}
      lut={lut}
      onPress={() =>
        dispatch({
          type: 'layer/patchData',
          id: imageId,
          patch: { color: { lut: { id: lut.id, intensity: 1 } } },
        })
      }
    />
  ))
}

export function MyEditor() {
  return (
    <EditorProvider profile={CORE_POST_PROFILE} plugins={[lutsClassic]}>
      <EditorCanvas style={{ flex: 1 }} />
      <MyFilterStrip />
    </EditorProvider>
  )
}

// ── Custom layer type (plugin) ──────────────────────────────────────
declare function PriceTagSkia(props: { data: unknown; scale: number }): React.ReactNode
declare function PricePanel(): React.ReactNode

export const priceTag: EditorPlugin = {
  id: 'acme.price-tag',
  layerTypes: [
    {
      type: 'acme.priceTag',
      defaultData: { amount: '$0', currency: 'USD' },
      render: ({ layer, scale }) => <PriceTagSkia data={layer.data} scale={scale} />,
      measure: () => ({ width: 0.3, height: 0.1 }),
    },
  ],
  tools: [{ id: 'acme.priceTag', label: 'Price', surfaces: ['story'], Panel: PricePanel }],
}

// ── Profiles ────────────────────────────────────────────────────────
export const STORY: EditorProfile = {
  id: 'story',
  canvas: { width: 1080, height: 1920 },
  aspects: [9 / 16],
  tools: ['sticker', 'text', 'draw', 'filter', 'adjust'],
  export: { format: 'jpeg', quality: 0.9 },
}

// ── Video ───────────────────────────────────────────────────────────
export function buildVideoDraft(introUri: string) {
  const intro = createVideoClip(
    'video',
    { uri: introUri },
    { duration: secondsToMicros(6), size: { width: 1080, height: 1920 } },
  )
  const history = createVideoHistory(createVideoProject({ clips: [intro] }))

  history.apply({ type: 'clip/trim', id: intro.id, sourceIn: 0, sourceOut: secondsToMicros(3) })
  history.apply({ type: 'history/undo' })

  return serializeVideo(history.present)
}

// ── Image inputs and normalization ──────────────────────────────────
export async function pickNormalizedPhoto() {
  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: 'images',
    // Must be < 1. At exactly 1 the picker returns the original bytes untouched,
    // so a HEIC stays HEIC — on Android it even lands in a file named `.jpeg`,
    // which Skia then fails to decode and the canvas comes up blank. Any value
    // below 1 re-encodes to a genuine JPEG on both platforms.
    quality: 0.99,
  })
  const asset = result.assets?.[0]
  return result.canceled || !asset ? null : asset.uri
}

export function CanvasWithAssetErrors() {
  return <EditorCanvas onError={(error) => console.warn('asset failed', error)} />
}
