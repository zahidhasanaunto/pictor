import { type ColorPipeline } from '@pictor/core'
import { Skia, type SkImage, type SkImageFilter, type SkPaint } from '@shopify/react-native-skia'
import { composeAdjustmentMatrix } from './math/colorMatrix'
import { lutShaderSource } from './math/lut'
import {
  CONVOLUTION_SHADER_SOURCE,
  convolutionSampleRadius,
  needsConvolutionPass,
} from './shaders/convolution'
import { EFFECTS_SHADER_SOURCE, needsEffectsPass } from './shaders/effects'

const effectCache = new Map<string, ReturnType<typeof Skia.RuntimeEffect.Make>>()

function getEffect(key: string, source: string) {
  let effect = effectCache.get(key)
  if (!effect) {
    effect = Skia.RuntimeEffect.Make(source)
    if (!effect) throw new Error(`failed to compile SkSL for "${key}"`)
    effectCache.set(key, effect)
  }
  return effect
}

export interface LutInput {
  image: SkImage
  intensity: number
  size: 16 | 32 | 64
}

export interface PipelineOptions {
  /**
   * Layer content size in document pixels. Runtime-shader image filters
   * evaluate in the layer's LOCAL (document px) space — verified on device:
   * shader `xy` spans exactly [0, layer size in doc px] at every preview
   * scale and export scale — so spatial uniforms are plain document px and
   * preview/export agree by construction.
   */
  width: number
  height: number
}

/**
 * Compose the full color pipeline into ONE SkImageFilter chain with a fixed,
 * documented order (a breaking change to reorder — ARCHITECTURE.md):
 *
 *   content → LUT → color-matrix product → highlights/shadows/vignette/grain
 *           → structure/sharpen convolution
 *
 * Every stage at rest is skipped entirely; returns null when nothing applies
 * (a provable no-op).
 */
export function buildColorPipelineFilter(
  pipeline: ColorPipeline,
  lut: LutInput | null,
  opts: PipelineOptions,
): SkImageFilter | null {
  let filter: SkImageFilter | null = null

  // 1 — LUT
  if (lut && lut.intensity > 0) {
    const effect = getEffect(`lut-${lut.size}`, lutShaderSource(lut.size))
    const builder = Skia.RuntimeShaderBuilder(effect)
    builder.setUniform('intensity', [Math.min(1, lut.intensity)])
    filter = Skia.ImageFilter.MakeRuntimeShaderWithChildren(
      builder,
      0,
      ['image', 'lut'],
      [filter, Skia.ImageFilter.MakeImage(lut.image)],
    )
  }

  const adjustments = pipeline.adjustments ?? {}

  // 2 — color-matrix product (exposure/brightness/contrast/saturation/warmth/tint/fade)
  const matrix = composeAdjustmentMatrix(adjustments)
  if (matrix) {
    filter = Skia.ImageFilter.MakeColorFilter(Skia.ColorFilter.MakeMatrix(matrix), filter)
  }

  // 3 — highlights / shadows / vignette / grain
  const effectsUniforms = {
    highlights: adjustments.highlights ?? 0,
    shadows: adjustments.shadows ?? 0,
    vignette: adjustments.vignette ?? 0,
    grain: adjustments.grain ?? 0,
  }
  if (needsEffectsPass(effectsUniforms)) {
    const effect = getEffect('effects', EFFECTS_SHADER_SOURCE)
    const builder = Skia.RuntimeShaderBuilder(effect)
    builder.setUniform('highlights', [effectsUniforms.highlights])
    builder.setUniform('shadows', [effectsUniforms.shadows])
    builder.setUniform('vignette', [effectsUniforms.vignette])
    builder.setUniform('grain', [effectsUniforms.grain])
    builder.setUniform('resolution', [opts.width, opts.height])
    filter = Skia.ImageFilter.MakeRuntimeShader(builder, 'image', filter)
  }

  // 4 — structure / sharpen convolution
  const sharpen = adjustments.sharpen ?? 0
  const structure = adjustments.structure ?? 0
  if (needsConvolutionPass(sharpen, structure)) {
    // 1 document px: constant kernel footprint relative to the image
    const px = 1
    const effect = getEffect('convolution', CONVOLUTION_SHADER_SOURCE)
    const builder = Skia.RuntimeShaderBuilder(effect)
    builder.setUniform('sharpen', [sharpen])
    builder.setUniform('structure', [structure])
    builder.setUniform('px', [px])
    filter = Skia.ImageFilter.MakeRuntimeShaderWithChildren(
      builder,
      convolutionSampleRadius(px),
      ['image'],
      [filter],
    )
  }

  // DECISION: pipeline.customShader stays inert in v1 (CLAUDE.md out-of-scope).
  return filter
}

/** Wrap the composed filter into a saveLayer paint for <Group layer={…}>. */
export function pipelinePaint(filter: SkImageFilter): SkPaint {
  const paint = Skia.Paint()
  paint.setImageFilter(filter)
  return paint
}
