/**
 * 3×3 convolution pass for structure and sharpen — an unsharp mask against
 * the 8-neighbour average. `sharpen` samples at 1px for edge acuity,
 * `structure` at a wider radius for local contrast. Skipped when both are 0.
 */
export const CONVOLUTION_SHADER_SOURCE = `
uniform shader image;
uniform float sharpen;
uniform float structure;
uniform float px; // sample step in pixels (scaled with render scale)

half3 blurAt(float2 xy, float r) {
  half3 sum = half3(0.0);
  for (int dx = -1; dx <= 1; dx++) {
    for (int dy = -1; dy <= 1; dy++) {
      sum += image.eval(xy + float2(float(dx), float(dy)) * r).rgb;
    }
  }
  return sum / 9.0;
}

half4 main(float2 xy) {
  half4 color = image.eval(xy);
  half3 c = color.rgb;
  if (sharpen != 0.0) {
    c += (c - blurAt(xy, px)) * half(sharpen) * half(1.2);
  }
  if (structure != 0.0) {
    c += (c - blurAt(xy, px * 3.0)) * half(structure) * half(0.7);
  }
  return half4(clamp(c, 0.0, 1.0), color.a);
}
`

export function needsConvolutionPass(sharpen: number, structure: number): boolean {
  return sharpen !== 0 || structure !== 0
}

/** Sample radius the runtime shader needs for MakeRuntimeShaderWithChildren. */
export function convolutionSampleRadius(px: number): number {
  return Math.ceil(px * 3)
}
