/**
 * Where a speed slider's thumb sits, and what speed that means.
 *
 * The reference runs 0.1× to 10.0× continuously, and the mapping is **not
 * linear**: 200 px of travel covers 0.1→1.0 while 143 px covers 1.0→1.9. That
 * asymmetry is the point. Most edits live within a factor of two of normal
 * speed, so that is where the travel should be spent; a linear slider would put
 * 1.0× a tenth of the way along and make every ordinary adjustment a
 * pixel-hunting exercise.
 *
 * So the curve is logarithmic on each side of 1×, with a different rate either
 * side, and 1× sits at a measured fraction of the track rather than the middle.
 *
 * **This is an approximation of five measured points, not the reference's own
 * function.** The samples are pinned in the tests with a stated tolerance, and
 * the curve is documented as unverified in
 * `docs/research/reels-editor-ux.md`. Claiming to have recovered the exact
 * function from five points would be a fabrication.
 *
 * @experimental
 */

/** The measured lower extreme. @experimental */
export const MIN_SPEED = 0.1
/** The measured upper extreme. @experimental */
export const MAX_SPEED = 10

/**
 * Where 1× sits along the track.
 *
 * Measured: the thumb was at 350 px on a track running 150–790, so 200/640.
 * Not 0.5, and not derived from the range — a value taken from the device.
 *
 * @experimental
 */
export const UNITY_FRACTION: number = 0.3125

/**
 * Speeds the reference marks on the track.
 *
 * Drawn, and **not magnetic**: dragging past one lands on 1.9×, not 2.0×. They
 * are a legend, not a set of stops, and treating them as stops would make the
 * slider disagree with the reference in the one place a user would notice.
 *
 * @experimental
 */
export const SPEED_DETENTS: readonly number[] = [1, 2, 5]

const log10 = (n: number) => Math.log(n) / Math.LN10

/**
 * Track fraction → speed.
 *
 * `fraction` is 0 at the left end and 1 at the right. Clamped rather than
 * extrapolated: a thumb dragged past the end means the end, not 12×.
 *
 * @experimental
 */
export function speedAtFraction(fraction: number): number {
  const f = Math.max(0, Math.min(1, fraction))
  if (f <= UNITY_FRACTION) {
    // 0.1 → 1.0, logarithmically, over the first stretch.
    const t = UNITY_FRACTION === 0 ? 1 : f / UNITY_FRACTION
    return Math.pow(10, log10(MIN_SPEED) * (1 - t))
  }
  const t = (f - UNITY_FRACTION) / (1 - UNITY_FRACTION)
  return Math.pow(10, log10(MAX_SPEED) * t)
}

/**
 * Speed → track fraction. The exact inverse of {@link speedAtFraction}.
 *
 * Needed to place the thumb for a clip that already has a speed, and to draw
 * the detents. A separate approximation here would put the 2× dot somewhere the
 * slider does not actually produce 2×.
 *
 * @experimental
 */
export function fractionAtSpeed(speed: number): number {
  const s = Math.max(MIN_SPEED, Math.min(MAX_SPEED, speed))
  if (s <= 1) {
    const t = 1 - log10(s) / log10(MIN_SPEED)
    return t * UNITY_FRACTION
  }
  const t = log10(s) / log10(MAX_SPEED)
  return UNITY_FRACTION + t * (1 - UNITY_FRACTION)
}

/**
 * How the value is written next to the slider: one decimal and an `x`.
 *
 * Rounded **for display only**. The stored speed is whatever the finger chose,
 * because rounding the value itself is snapping by another name — the reference
 * reports 1.9× and means it.
 *
 * @experimental
 */
export function formatSpeed(speed: number): string {
  return `${speed.toFixed(1)}x`
}
