/**
 * Minimal zoom so a width×height crop window stays fully covered by its own
 * content after the content rotates by `rad` about the window centre — the
 * IG straighten behaviour (no background wedges in the corners).
 *
 * Derivation: the window rotated by -rad must fit inside the scaled content;
 * its axis-aligned bounds are (w·|cos| + h·|sin|) × (w·|sin| + h·|cos|).
 */
export function straightenCoverScale(width: number, height: number, rad: number): number {
  if (width <= 0 || height <= 0 || rad === 0) return 1
  const s = Math.abs(Math.sin(rad))
  const c = Math.abs(Math.cos(rad))
  return Math.max((width * c + height * s) / width, (width * s + height * c) / height)
}
