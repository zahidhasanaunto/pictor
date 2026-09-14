import {
  effectiveAdjustments,
  needsTiltShift,
  tiltShiftUniforms,
  tintingUniforms,
  type ColorPipeline,
  type TiltShift,
} from '@pictor-sdk/core'
import { Skia, TileMode, type SkImage, type SkImageFilter, type SkPaint } from '@shopify/react-native-skia'
import { composeAdjustmentMatrix } from './math/colorMatrix'
import { lutShaderSource } from './math/lut'
import {
  CONVOLUTION_SHADER_SOURCE,
  convolutionSampleRadius,
  needsConvolutionPass,
} from './shaders/convolution'
import { EFFECTS_SHADER_SOURCE, needsEffectsPass } from './shaders/effects'
import { TILT_SHIFT_SHADER_SOURCE } from './shaders/tiltShift'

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

/** A resolved LUT ready to sample: the decoded strip, its size, and how far to blend. */
export interface LutInput {
  image: SkImage
  intensity: number
  size: 16 | 32 | 64
}

/** What the colour pipeline needs beyond the layer's own colour state. */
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
  /**
   * Selective focus. Not part of `ColorPipeline` — it is geometry, not colour —
   * but it belongs in this chain so a layer still composes to one filter and
   * the single render path is preserved.
   */
  tiltShift?: TiltShift
}

/**
 * Compose the full color pipeline into ONE SkImageFilter chain with a fixed,
 * documented order (a breaking change to reorder — ARCHITECTURE.md):
 *
 *   content → LUT → color-matrix product → highlights/shadows/tinting/vignette
 *           /grain → structure/sharpen convolution → tilt-shift blur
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

  // Lux contributes adjustment deltas rather than a pass of its own, so it
  // lands on the stages below and preview/export parity is automatic. It reads
  // the analysis *stored in the document*, never a fresh one.
  const adjustments = effectiveAdjustments(pipeline.adjustments, pipeline.lux)

  // 2 — color-matrix product (exposure/brightness/contrast/saturation/warmth/tint/fade)
  const matrix = composeAdjustmentMatrix(adjustments)
  if (matrix) {
    filter = Skia.ImageFilter.MakeColorFilter(Skia.ColorFilter.MakeMatrix(matrix), filter)
  }

  // 3 — highlights / shadows / split toning / vignette / grain
  const tints = tintingUniforms(pipeline.tinting)
  const effectsUniforms = {
    highlights: adjustments.highlights ?? 0,
    shadows: adjustments.shadows ?? 0,
    vignette: adjustments.vignette ?? 0,
    grain: adjustments.grain ?? 0,
    shadowTintMix: tints.shadows.mix,
    highlightTintMix: tints.highlights.mix,
  }
  if (needsEffectsPass(effectsUniforms)) {
    const effect = getEffect('effects', EFFECTS_SHADER_SOURCE)
    const builder = Skia.RuntimeShaderBuilder(effect)
    builder.setUniform('highlights', [effectsUniforms.highlights])
    builder.setUniform('shadows', [effectsUniforms.shadows])
    builder.setUniform('vignette', [effectsUniforms.vignette])
    builder.setUniform('grain', [effectsUniforms.grain])
    builder.setUniform('resolution', [opts.width, opts.height])
    builder.setUniform('shadowTint', tints.shadows.color)
    builder.setUniform('shadowTintMix', [effectsUniforms.shadowTintMix])
    builder.setUniform('highlightTint', tints.highlights.color)
    builder.setUniform('highlightTintMix', [effectsUniforms.highlightTintMix])
    // Chained through the multi-child entry point like the LUT and convolution
    // stages. The single-child `MakeRuntimeShader` variant silently produced an
    // *unfiltered* image whenever this pass had an input filter to chain from —
    // so any combination of a matrix adjustment with a highlights/shadows/
    // vignette/grain one rendered as though nothing were applied at all.
    // Verified on device: brightness+shadows together used to render the
    // untouched source, and now composes.
    filter = Skia.ImageFilter.MakeRuntimeShaderWithChildren(builder, 0, ['image'], [filter])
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

  // 5 — tilt shift, last so it blurs the finished grade rather than fighting
  // the sharpen stage above it. Appended to the documented order rather than
  // inserted into it, so no existing document's output moves.
  if (needsTiltShift(opts.tiltShift)) {
    const u = tiltShiftUniforms(opts.tiltShift!, opts.width, opts.height)
    const effect = getEffect('tiltShift', TILT_SHIFT_SHADER_SOURCE)
    const builder = Skia.RuntimeShaderBuilder(effect)
    builder.setUniform('mode', [u.mode])
    builder.setUniform('center', u.center)
    builder.setUniform('radius', [u.radius])
    builder.setUniform('feather', [u.feather])
    builder.setUniform('normal', u.normal)
    // Name the image extent explicitly: a saveLayer's backing allocation is
    // backend/scale-dependent and must not define blur edge sampling.
    const blurInput = Skia.ImageFilter.MakeCrop(
      Skia.XYWHRect(0, 0, opts.width, opts.height), TileMode.Clamp, filter,
    )
    filter = Skia.ImageFilter.MakeRuntimeShaderWithChildren(
      builder,
      0,
      ['image', 'blurred'],
      [filter, Skia.ImageFilter.MakeBlur(u.sigma, u.sigma, TileMode.Clamp, blurInput)],
    )
    // Clamp extends the input for sampling only, not the visible image bounds.
    filter = Skia.ImageFilter.MakeCrop(
      Skia.XYWHRect(0, 0, opts.width, opts.height), TileMode.Decal, filter,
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
