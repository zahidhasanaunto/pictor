import { type AdjustmentKey, type Adjustments, type ImageLayerData, type Transform } from './types'

/**
 * Small, pure helpers behind the editing controls that were missing from the
 * default UI: per-adjustment reset, and layer flipping.
 *
 * @experimental
 */

/** Which way a flip mirrors the layer. */
export type FlipAxis = 'horizontal' | 'vertical'

/**
 * The patch that clears one adjustment.
 *
 * Sets the key to `undefined`, which the reducer's deep merge treats as a
 * deletion, so a reset adjustment leaves nothing behind in the serialized
 * document rather than a `0` that renders as a no-op. Naming only the one key
 * is what keeps the reset scoped: the merge leaves its siblings untouched.
 *
 * Dispatched with `layer/patchData` inside whatever tool session is open, so it
 * is part of that session's single undo entry rather than one of its own.
 */
export function adjustmentResetPatch(key: AdjustmentKey): Partial<ImageLayerData> {
  return { color: { adjustments: { [key]: undefined } } } as unknown as Partial<ImageLayerData>
}

/** Whether an adjustment is set to something that actually changes the image. */
export function hasAdjustment(
  adjustments: Adjustments | undefined,
  key: AdjustmentKey,
): boolean {
  const value = adjustments?.[key]
  return value !== undefined && value !== 0
}

/**
 * The transform patch that flips a layer on one axis.
 *
 * A toggle, and only ever the one flag: position, scale and rotation belong to
 * the user, and mirroring must not move the layer or change its size. Because
 * the renderer and `docPointToLayerLocal` both read the same two flags, hit
 * testing follows the rendered result without any extra work.
 */
export function flipPatch(transform: Transform, axis: FlipAxis): Partial<Transform> {
  return axis === 'horizontal'
    ? { flipX: !(transform.flipX ?? false) }
    : { flipY: !(transform.flipY ?? false) }
}

/** Whether a layer is currently mirrored on the given axis. */
export function isFlipped(transform: Transform, axis: FlipAxis): boolean {
  return (axis === 'horizontal' ? transform.flipX : transform.flipY) ?? false
}
