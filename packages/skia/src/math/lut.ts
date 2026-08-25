/**
 * Coordinate math for LUT strips: an N³ cube flattened into a square strip of
 * N×N tiles, each N×N pixels (64³ → 8×8 tiles of 64×64 = 512×512). Tile index
 * is the blue slice; within a tile x = red, y = green.
 */

export interface LutLayout {
  /** cube edge length (16 | 32 | 64) */
  size: number
  /** tiles per strip row/column */
  tilesPerRow: number
  /** strip pixel width/height */
  stripSize: number
}

export function lutLayout(size: 16 | 32 | 64 = 64): LutLayout {
  const tilesPerRow = Math.round(Math.sqrt(size))
  if (tilesPerRow * tilesPerRow !== size) {
    throw new Error(`LUT size ${size} is not a perfect square of tiles`)
  }
  return { size, tilesPerRow, stripSize: tilesPerRow * size }
}

/**
 * Pixel coordinates in the strip for a normalized rgb triple, without
 * interpolation (nearest slice). Mirrors the SkSL below; used by tests and
 * the LUT-pack generator.
 */
export function lutTexel(
  r: number,
  g: number,
  b: number,
  layout: LutLayout,
): { x: number; y: number } {
  const n = layout.size
  const slice = Math.min(n - 1, Math.max(0, Math.round(b * (n - 1))))
  const tileX = slice % layout.tilesPerRow
  const tileY = Math.floor(slice / layout.tilesPerRow)
  const x = tileX * n + Math.min(n - 1, Math.max(0, Math.round(r * (n - 1))))
  const y = tileY * n + Math.min(n - 1, Math.max(0, Math.round(g * (n - 1))))
  return { x, y }
}

/**
 * SkSL for the LUT pass. Two child shaders: the layer content (`image`) and
 * the strip (`lut`). `intensity` mixes original ↔ graded inside the shader.
 * Blue is trilinearly interpolated across the two nearest slices.
 */
export function lutShaderSource(size: 16 | 32 | 64 = 64): string {
  const { size: n, tilesPerRow } = lutLayout(size)
  return `
uniform shader image;
uniform shader lut;
uniform float intensity;

const float SIZE = ${n}.0;
const float TILES = ${tilesPerRow}.0;

half3 sampleLut(float slice, half3 c) {
  float tileX = mod(slice, TILES);
  float tileY = floor(slice / TILES);
  float x = tileX * SIZE + 0.5 + c.r * (SIZE - 1.0);
  float y = tileY * SIZE + 0.5 + c.g * (SIZE - 1.0);
  return lut.eval(float2(x, y)).rgb;
}

half4 main(float2 xy) {
  half4 color = image.eval(xy);
  half3 c = clamp(color.rgb, 0.0, 1.0);
  float b = c.b * (SIZE - 1.0);
  float slice0 = floor(b);
  float slice1 = min(slice0 + 1.0, SIZE - 1.0);
  half3 graded = mix(sampleLut(slice0, c), sampleLut(slice1, c), half(b - slice0));
  return half4(mix(color.rgb, graded, half(intensity)), color.a);
}
`
}
