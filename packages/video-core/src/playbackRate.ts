/**
 * Composing a clip's own speed with the user's preview rate.
 *
 * These are two different things that multiply. A clip stored at 2× previewed
 * at 2× has to play at 4×, and the timeline already says so: its duration was
 * computed from the clip speed, and the preview rate is a viewing choice on top.
 *
 * The danger is the product leaving what a decoder will actually do. A player
 * asked for 20× may clamp silently, and then the picture advances at one rate
 * while the timeline counts at another — a drift that looks like a broken clock
 * and is really an unreported refusal. **So the composition is clamped here,
 * once, and the caller is told.** Both the adapter and the UI use this function,
 * which is what keeps them from disagreeing.
 *
 * @experimental
 */

/**
 * The range a rate may be handed to a player.
 *
 * Chosen to match the reference's own slider — 0.1× to 10× — rather than to a
 * decoder datasheet. That bound is measured, and anything wider would be a
 * number invented here.
 */
export const MIN_PLAYBACK_RATE = 0.1
export const MAX_PLAYBACK_RATE = 10

/** @experimental */
export interface ComposedRate {
  /** What to hand the player. Always within the range. */
  rate: number
  /** What the two values asked for, before clamping. */
  requested: number
  /**
   * True when the request had to be reduced.
   *
   * A caller must surface this rather than ignore it: a clamped rate means the
   * picture and the timeline would disagree if the timeline were left alone.
   */
  constrained: boolean
}

/**
 * Multiply a clip's speed by a preview rate, and clamp the result.
 *
 * Non-finite or non-positive inputs fall back to 1 rather than propagating: a
 * zero rate stops playback in a way no user asked for, and a NaN reaches the
 * decoder as undefined behaviour.
 *
 * @experimental
 */
export function composeRate(clipSpeed: number, previewRate: number): ComposedRate {
  const speed = Number.isFinite(clipSpeed) && clipSpeed > 0 ? clipSpeed : 1
  const preview = Number.isFinite(previewRate) && previewRate > 0 ? previewRate : 1
  const requested = speed * preview
  const rate = Math.min(MAX_PLAYBACK_RATE, Math.max(MIN_PLAYBACK_RATE, requested))
  return { rate, requested, constrained: rate !== requested }
}

/**
 * Which preview rates a clip can actually be played at.
 *
 * The honest alternative to clamping silently: offer the user only the rates
 * that compose to something playable. A 10× clip has no 2× preview, and saying
 * so up front beats accepting the tap and quietly doing something else.
 *
 * @experimental
 */
export function availablePreviewRates(
  clipSpeed: number,
  rates: readonly number[],
): number[] {
  return rates.filter((rate) => !composeRate(clipSpeed, rate).constrained)
}
