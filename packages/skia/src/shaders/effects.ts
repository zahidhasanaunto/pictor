/**
 * One SkSL pass for the adjustments that can't be a color matrix:
 * highlights / shadows (luma-masked lift), split-tone colour casts on the same
 * two masks, vignette (radial), grain (hash noise). Uniforms at 0 make every
 * term vanish; the pass is skipped entirely when they all are (see
 * needsEffectsPass).
 */
export const EFFECTS_SHADER_SOURCE = `
uniform shader image;
uniform float highlights;
uniform float shadows;
uniform float vignette;
uniform float grain;
uniform float2 resolution;
// Split toning. Each mix uniform is already strength x TINT_MAX_MIX, so 0
// makes the whole term vanish - the same provable no-op the scalars have.
uniform float3 shadowTint;
uniform float shadowTintMix;
uniform float3 highlightTint;
uniform float highlightTintMix;

float hash(float2 p) {
  return fract(sin(dot(p, float2(127.1, 311.7))) * 43758.5453123);
}

half4 main(float2 xy) {
  half4 color = image.eval(xy);
  half3 c = color.rgb;
  half l = dot(c, half3(0.2126, 0.7152, 0.0722));

  // highlights: compress or boost the bright end
  half hMask = smoothstep(0.45, 1.0, l);
  c += half(highlights) * hMask * (half(1.0) - l) * half(0.55);

  // shadows: lift or crush the dark end
  half sMask = half(1.0) - smoothstep(0.0, 0.55, l);
  c += half(shadows) * sMask * l * half(1.1) + half(shadows) * sMask * half(0.05);

  // split toning: each cast rides the mask that already defines its end of the
  // range, so a shadow tint cannot reach above the shadow mask and a highlight
  // tint cannot reach below the highlight one.
  if (shadowTintMix != 0.0) {
    c = mix(c, half3(shadowTint), sMask * half(shadowTintMix));
  }
  if (highlightTintMix != 0.0) {
    c = mix(c, half3(highlightTint), hMask * half(highlightTintMix));
  }

  // vignette: darken (v > 0) or lighten (v < 0) toward corners
  if (vignette != 0.0) {
    float2 uv = xy / resolution - 0.5;
    float d = length(uv) * 1.41421356;
    half v = half(smoothstep(0.45, 1.05, d) * vignette * 0.85);
    c *= half(1.0) - v;
  }

  // grain: monochrome hash noise
  if (grain != 0.0) {
    half n = half(hash(floor(xy)) - 0.5);
    c += n * half(grain) * half(0.12);
  }

  return half4(clamp(c, 0.0, 1.0), color.a);
}
`

export interface EffectsUniforms {
  highlights: number
  shadows: number
  vignette: number
  grain: number
  /** Already strength x TINT_MAX_MIX; 0 when the tint is absent or inert. */
  shadowTintMix: number
  highlightTintMix: number
}

export function needsEffectsPass(u: EffectsUniforms): boolean {
  return (
    u.highlights !== 0 ||
    u.shadows !== 0 ||
    u.vignette !== 0 ||
    u.grain !== 0 ||
    u.shadowTintMix !== 0 ||
    u.highlightTintMix !== 0
  )
}
