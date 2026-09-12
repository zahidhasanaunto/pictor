import {
  luxControlState,
  luxIntensityPatch,
  useEditor,
  type ImageLayerData,
  type LuxState,
} from '@pictor-sdk/core'
import { useLuxAnalysis } from '@pictor-sdk/skia'
import React from 'react'
import { Pressable, Text, View } from 'react-native'
import { Slider } from '../components/Slider'
import { useTheme } from '../theme'
import { useTargetImageLayer } from './useTargetImageLayer'

/**
 * Lux: one intensity slider over an analysis of the photograph.
 *
 * Two things distinguish it from the 13 adjustments, both taken from
 * measurement (`docs/research/photo-editor-ux.md`):
 *
 *  * the slider is **one-directional and rests at zero**, not centred — Lux is
 *    an amount of correction, and there is no meaningful negative;
 *  * the correction itself is **image-dependent**. The same slider position
 *    lifts a flat photograph's highlights and pulls a well-exposed one's down.
 *
 * The analysis is written into the document the moment the user engages the
 * slider, and everything afterwards — preview, undo, save, export — reads it
 * from there. Recomputing at render time would let a different decode, a
 * resized preview or a future analyzer quietly restyle an existing document.
 */
export function LuxPanel() {
  const { dispatch } = useEditor()
  const theme = useTheme()
  const layer = useTargetImageLayer()
  const data = layer?.data as ImageLayerData | undefined
  const proposal = useLuxAnalysis(data?.source)

  if (!layer || !data) return null
  const stored: LuxState | undefined = data.color.lux
  const intensity = stored?.intensity ?? 0
  // Once stored, the document's analysis wins — that is the whole point. Until
  // one exists, the control is inert rather than falling back to a neutral
  // proposal: a neutral analysis stored during a slow decode would render as
  // nothing *and* suppress the real proposal permanently.
  const state = luxControlState(stored, proposal)

  const setIntensity = (value: number) => {
    const lux = luxIntensityPatch(state, value)
    if (!lux) return
    dispatch({ type: 'layer/patchData', id: layer.id, patch: { color: { lux } } })
  }

  /**
   * Clear Lux entirely — `undefined` deletes the key, so the document returns
   * to the shape it had before Lux was ever touched and the render path skips
   * the contribution instead of adding zeroes.
   *
   * Inside the tool session's batch, like every other reset: Cancel rolls it
   * back with the rest and Done commits it as one entry.
   */
  const reset = () =>
    dispatch({
      type: 'layer/patchData',
      id: layer.id,
      patch: { color: { lux: undefined } } as unknown as Record<string, unknown>,
    })

  return (
    <View style={{ backgroundColor: theme.colors.background, paddingBottom: theme.spacing.md }}>
      <View style={{ paddingHorizontal: theme.spacing.lg }}>
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'center',
            gap: theme.spacing.sm,
            minHeight: 28,
          }}
        >
          <Text
            style={{
              color: theme.colors.textMuted,
              textAlign: 'center',
              fontSize: theme.font.sizeSm,
            }}
          >
            {state.pending ? 'Analyzing…' : `Lux ${intensity === 0 ? '' : Math.round(intensity * 100)}`}
          </Text>
          {intensity > 0 ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Reset Lux"
              onPress={reset}
              hitSlop={8}
              style={{
                paddingHorizontal: theme.spacing.sm,
                paddingVertical: 2,
                borderRadius: theme.radii.sm,
                borderWidth: 1,
                borderColor: theme.colors.track,
              }}
            >
              <Text style={{ color: theme.colors.text, fontSize: theme.font.sizeSm }}>Reset</Text>
            </Pressable>
          ) : null}
        </View>
        <Slider
          value={intensity}
          min={0}
          max={1}
          centered={false}
          disabled={!state.interactive}
          testID="lux-slider"
          valueLabel={`${Math.round(intensity * 100)}`}
          onStart={() => dispatch({ type: 'history/beginBatch', label: 'lux' })}
          onChange={setIntensity}
          onEnd={() => dispatch({ type: 'history/endBatch' })}
        />
      </View>
    </View>
  )
}
