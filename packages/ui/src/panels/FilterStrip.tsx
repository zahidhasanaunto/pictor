import { baseImageLayer, useEditor, useLuts, type ImageLayerData, type LutRef } from '@pictor-sdk/core'
import { useRenderer } from '@pictor-sdk/skia'
import { Canvas, Image as SkiaImage, type SkImage } from '@shopify/react-native-skia'
import React, { useEffect, useState } from 'react'
import { Pressable, ScrollView, Text, View } from 'react-native'
import { useTheme } from '../theme'
import { Slider } from '../components/Slider'
import { useTargetImageLayer } from './useTargetImageLayer'

const THUMB = 84

/**
 * The base photo — the bottom-most image layer.
 *
 * Unchanged, and deliberately still available: some capabilities are genuinely
 * about *the base photo* rather than about whichever photo is selected — Story
 * media placement and the derived background are computed from it. Panels that
 * edit "the current image" use {@link useTargetImageLayer} instead.
 */
export function useBaseImageLayer() {
  const { document } = useEditor()
  return baseImageLayer(document)
}

function Thumb({ lut, label, active }: { lut: LutRef | undefined; label: string; active: boolean }) {
  const { document } = useEditor()
  const renderer = useRenderer()
  const theme = useTheme()
  const [image, setImage] = useState<SkImage | null>(null)
  const lutId = lut?.id
  const lutIntensity = lut?.intensity

  // cached by (source, crop, lut) inside the renderer — free after first render
  useEffect(() => {
    let alive = true
    const requestedLut = lutId === undefined ? undefined : { id: lutId, intensity: lutIntensity ?? 1 }
    renderer
      .renderThumbnailImage(document, requestedLut, THUMB)
      .then((img) => alive && setImage(img))
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [renderer, document, lutId, lutIntensity])

  return (
    <View style={{ alignItems: 'center', gap: 4 }}>
      <Text
        style={{
          color: active ? theme.colors.accent : theme.colors.textMuted,
          fontSize: theme.font.sizeSm,
        }}
      >
        {label}
      </Text>
      <View
        style={{
          width: THUMB,
          height: THUMB,
          borderRadius: theme.radii.sm,
          overflow: 'hidden',
          borderWidth: active ? 2 : 0,
          borderColor: theme.colors.accent,
          backgroundColor: theme.colors.surface,
        }}
      >
        {image ? (
          <Canvas style={{ width: THUMB, height: THUMB }}>
            <SkiaImage image={image} x={0} y={0} width={THUMB} height={THUMB} fit="cover" />
          </Canvas>
        ) : null}
      </View>
    </View>
  )
}

/**
 * The LUT filter strip: live thumbnails, tap to apply, second tap on the
 * active filter reveals the intensity slider.
 */
export function FilterStrip() {
  const { dispatch } = useEditor()
  const luts = useLuts()
  const theme = useTheme()
  const layer = useTargetImageLayer()
  const [intensityFor, setIntensityFor] = useState<string | null>(null)

  if (!layer) return null
  const color = (layer.data as ImageLayerData).color
  const activeLut = color.lut

  const applyLut = (lutId: string | null) => {
    if (lutId === null) {
      dispatch({ type: 'layer/patchData', id: layer.id, patch: { color: { lut: undefined } } })
      setIntensityFor(null)
      return
    }
    if (activeLut?.id === lutId) {
      // second tap → intensity slider
      setIntensityFor((cur) => (cur === lutId ? null : lutId))
      return
    }
    dispatch({
      type: 'layer/patchData',
      id: layer.id,
      patch: { color: { lut: { id: lutId, intensity: 1 } } },
    })
  }

  return (
    <View style={{ backgroundColor: theme.colors.background }}>
      {intensityFor && activeLut?.id === intensityFor ? (
        <View style={{ paddingHorizontal: theme.spacing.lg }}>
          <Slider
            value={activeLut.intensity}
            min={0}
            max={1}
            centered={false}
            valueLabel={`${Math.round(activeLut.intensity * 100)}`}
            onStart={() => dispatch({ type: 'history/beginBatch', label: 'intensity' })}
            onChange={(intensity) =>
              dispatch({
                type: 'layer/patchData',
                id: layer.id,
                patch: { color: { lut: { id: intensityFor, intensity } } },
              })
            }
            onEnd={() => dispatch({ type: 'history/endBatch' })}
          />
        </View>
      ) : null}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ gap: theme.spacing.sm, padding: theme.spacing.md }}
        style={{ flexGrow: 0 }}
      >
        <Pressable onPress={() => applyLut(null)}>
          <Thumb lut={undefined} label="Original" active={!activeLut} />
        </Pressable>
        {luts.map((lut) => (
          <Pressable key={lut.id} onPress={() => applyLut(lut.id)}>
            <Thumb
              lut={{ id: lut.id, intensity: 1 }}
              label={lut.label}
              active={activeLut?.id === lut.id}
            />
          </Pressable>
        ))}
      </ScrollView>
    </View>
  )
}
