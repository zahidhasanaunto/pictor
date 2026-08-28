import { type ColorTint, type Tinting } from './types'

/**
 * Split toning — a colour cast on the shadows, another on the highlights.
 *
 * Pure, so core owns the whole meaning of the feature and the renderer only
 * has to hand the numbers to a shader. Specified from first principles rather
 * than measured: unlike Lux, where whether the correction depended on the image
 * was a genuine architectural fork that measurement settled, tinting has no
 * comparable unknown — a colour plus a strength applied through a luminance
 * mask is ordinary colour grading, and copying a particular editor's swatch
 * palette would be copying its design rather than matching its behaviour.
 *
 * @experimental
 */

export interface Rgb {
  r: number
  g: number
  b: number
}

/**
 * Parse `#rgb` / `#rrggbb` to 0..1 channels, or `null` if it is neither.
 *
 * Returning `null` rather than a default keeps a typo from silently becoming
 * black — which, applied as a shadow tint, looks like a plausible edit rather
 * than a mistake.
 */
export function parseHexColor(hex: string): Rgb | null {
  const value = hex.trim().replace(/^#/, '')
  const expanded =
    value.length === 3
      ? value
          .split('')
          .map((ch) => ch + ch)
          .join('')
      : value
  if (expanded.length !== 6 || !/^[0-9a-fA-F]{6}$/.test(expanded)) return null
  return {
    r: parseInt(expanded.slice(0, 2), 16) / 255,
    g: parseInt(expanded.slice(2, 4), 16) / 255,
    b: parseInt(expanded.slice(4, 6), 16) / 255,
  }
}

/**
 * How far a full-strength tint pulls a fully-masked pixel toward its colour.
 *
 * Chosen, not derived. At 1 the tint would replace the image's colour outright
 * in the deepest shadows, which reads as a bug rather than a grade; a half
 * mix is unmistakably coloured while still leaving the photograph's own colour
 * legible underneath.
 */
export const TINT_MAX_MIX = 0.5

const clamp01 = (v: number) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0)

/** A tint that will change nothing: absent, unparseable, or zero strength. */
export function isInertTint(tint: ColorTint | undefined): boolean {
  if (!tint) return true
  if (clamp01(tint.strength) === 0) return true
  return parseHexColor(tint.color) === null
}

/** Whether tinting contributes anything at all — false means the pass may skip it. */
export function needsTinting(tinting: Tinting | undefined): boolean {
  if (!tinting) return false
  return !isInertTint(tinting.shadows) || !isInertTint(tinting.highlights)
}

/** One tint reduced to what a shader needs: a colour and a mix fraction. */
export interface TintUniform {
  /** The tint colour as 0..1 RGB. Zeroed when inert, so the shader term vanishes. */
  color: [number, number, number]
  /** Already multiplied by {@link TINT_MAX_MIX}: the mix fraction at full mask. */
  mix: number
}

/** A tint that contributes nothing — the shader's `mix` term collapses to zero. */
export const NO_TINT: TintUniform = { color: [0, 0, 0], mix: 0 }

/**
 * One tint as shader uniforms.
 *
 * An inert tint becomes an exact zero rather than a small number, so the
 * no-op is provable in the shader rather than merely invisible.
 */
export function tintUniform(tint: ColorTint | undefined): TintUniform {
  if (isInertTint(tint)) return NO_TINT
  const rgb = parseHexColor(tint!.color)!
  return { color: [rgb.r, rgb.g, rgb.b], mix: clamp01(tint!.strength) * TINT_MAX_MIX }
}

/** Both tints as shader uniforms. */
export function tintingUniforms(tinting: Tinting | undefined): {
  shadows: TintUniform
  highlights: TintUniform
} {
  return {
    shadows: tintUniform(tinting?.shadows),
    highlights: tintUniform(tinting?.highlights),
  }
}

/**
 * The patch that sets or clears one end's tint.
 *
 * `undefined` deletes the key through the reducer's deep merge, so a cleared
 * tint leaves nothing in the serialized document rather than a zero-strength
 * placeholder — the same rule reset follows everywhere else.
 */
export function tintPatch(
  end: 'shadows' | 'highlights',
  tint: ColorTint | undefined,
): { tinting: Record<string, ColorTint | undefined> } {
  return { tinting: { [end]: tint } }
}
