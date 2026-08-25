/**
 * One SkSL pass for the adjustments that can't be a color matrix:
 * highlights / shadows (luma-masked lift), vignette (radial), grain (hash
 * noise). Uniforms at 0 make every term vanish; the pass is skipped entirely
 * when all four are 0 (see needsEffectsPass).
 */
export const EFFECTS_SHADER_SOURCE = `
uniform shader image;
uniform float highlights;
uniform float shadows;
uniform float vignette;
uniform float grain;
uniform float2 resolution;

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
}

export function needsEffectsPass(u: EffectsUniforms): boolean {
  return u.highlights !== 0 || u.shadows !== 0 || u.vignette !== 0 || u.grain !== 0
}
