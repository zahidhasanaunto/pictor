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

/**
 * Media3's own playback-state constants, so a host never hard-codes a 4.
 *
 * Mirrors `androidx.media3.common.Player.State`. Named here rather than in the
 * adapter because the decision they feed — whether a Play press should replay —
 * is timeline arithmetic, and this package is where that is testable in Node.
 *
 * @experimental
 */
export const PLAYBACK_STATE = {
  idle: 1,
  buffering: 2,
  ready: 3,
  ended: 4,
} as const

/**
 * How close to the end still counts as the end, in microseconds.
 *
 * A player rarely stops on exactly the last microsecond: it stops on the last
 * *frame*, which at 24 fps is 41 666 us wide. Requiring exactness would leave
 * Play doing nothing at the one moment a user is most likely to press it. One
 * frame at 12 fps is the widest any real source needs, and it is far too narrow
 * to swallow a deliberate pause near the end.
 *
 * @experimental
 */
export const END_EPSILON_US = 83_333

/** What pressing Play should do. @experimental */
export interface PlayIntent {
  /** Seek here first. Null when playback should simply resume. */
  seekToUs: number | null
  /** Whether the player should be told to play at all. */
  play: boolean
  /** Why, for a counter or a log. */
  reason: 'resume' | 'replay' | 'empty'
}

/**
 * Decide what a Play press means.
 *
 * The case that matters is the end. A player that has finished reports `ended`
 * and sits at the last frame; telling it to play again does nothing, because
 * there is nothing after where it is. The transport then looks broken at
 * exactly the moment someone wants to watch their edit again — which is most of
 * the times they will press Play at all.
 *
 * Being at the end is decided from *either* signal: the player's own `ended`
 * state, or a position within {@link END_EPSILON_US} of the timeline's length.
 * They disagree in practice — a paused player parked on the final frame is not
 * `ended`, and a player that has ended after a seek may still report a stale
 * position — and the union is right because both mean "there is nothing left to
 * play from here".
 *
 * An empty timeline plays nothing at all rather than seeking into a project
 * with no clips.
 *
 * @experimental
 */
export function playIntent(input: {
  positionUs: number
  durationUs: number
  playbackState?: number
  ended?: boolean
}): PlayIntent {
  const { positionUs, durationUs } = input
  if (!(durationUs > 0)) return { seekToUs: null, play: false, reason: 'empty' }

  const atEnd =
    input.ended === true ||
    input.playbackState === PLAYBACK_STATE.ended ||
    positionUs >= durationUs - END_EPSILON_US

  if (atEnd) return { seekToUs: 0, play: true, reason: 'replay' }
  return { seekToUs: null, play: true, reason: 'resume' }
}
