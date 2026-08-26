import { type ResolvedLayerGestureConfig } from '@pictor/core'

/**
 * UI-thread twin of `composeLayerGesture` from @pictor/core.
 *
 * DECISION: the gesture math exists twice on purpose. @pictor/core must stay
 * free of Reanimated (invariant 5) and must run in plain Node, so it cannot
 * carry a `'worklet'` directive; but the preview has to recompute the
 * transform on the UI thread every frame, which requires a worklet. Rather
 * than rely on the consumer's Babel config workletizing another package's
 * source, the worklet lives here — and `worklet-parity.test.ts` asserts the
 * two implementations agree across a grid of inputs, so they cannot drift.
 *
 * Keep this function free of imports and closures over anything but plain
 * numbers and frozen config objects.
 */
export interface WorkletTransform {
  x: number
  y: number
  scale: number
  rotation: number
  snapCenterX: boolean
  snapCenterY: boolean
  snapRotation: boolean
}

export interface WorkletBase {
  x: number
  y: number
  scale: number
  rotation: number
}

export interface WorkletInput {
  panX: number
  panY: number
  pinch: number
  rotate: number
  focalX: number
  focalY: number
}

export interface WorkletPrevSnap {
  centerX: boolean
  centerY: boolean
  rotation: boolean
}

export function composeLayerGestureUI(
  base: WorkletBase,
  input: WorkletInput,
  aspect: number,
  config: ResolvedLayerGestureConfig,
  previous: WorkletPrevSnap,
  settle: boolean,
): WorkletTransform {
  'worklet'
  const requested = base.scale * input.pinch
  let scale: number
  if (settle) {
    scale = Math.min(config.maxScale, Math.max(config.minScale, requested))
  } else if (requested < config.minScale) {
    scale = config.minScale - (config.minScale - requested) * config.scaleResistance
  } else if (requested > config.maxScale) {
    scale = config.maxScale + (requested - config.maxScale) * config.scaleResistance
  } else {
    scale = requested
  }

  const ratio = scale / Math.max(base.scale, 1e-9)
  const rotationDelta = config.rotationEnabled ? input.rotate : 0

  const dx = base.x - input.focalX
  const dy = (base.y - input.focalY) * aspect
  const cos = Math.cos(rotationDelta)
  const sin = Math.sin(rotationDelta)
  const rx = (dx * cos - dy * sin) * ratio
  const ry = (dx * sin + dy * cos) * ratio

  let x = input.focalX + rx + input.panX
  let y = input.focalY + ry / aspect + input.panY
  let rotation = base.rotation + rotationDelta

  let snapCenterX = false
  let snapCenterY = false
  let snapRotation = false

  if (config.centerSnap !== false) {
    const engage = config.centerSnap
    const release = Math.max(engage, config.centerSnapRelease)
    const tx = previous.centerX ? release : engage
    if (Math.abs(x - 0.5) <= tx + 1e-9) {
      x = 0.5
      snapCenterX = true
    }
    const ty = previous.centerY ? release : engage
    if (Math.abs(y - 0.5) <= ty + 1e-9) {
      y = 0.5
      snapCenterY = true
    }
  }

  if (config.rotationSnap !== false && config.rotationEnabled) {
    const engage = config.rotationSnap
    const release = Math.max(engage, config.rotationSnapRelease)
    const step = Math.PI / 2
    const nearest = Math.round(rotation / step) * step
    const tr = previous.rotation ? release : engage
    if (Math.abs(rotation - nearest) <= tr + 1e-9) {
      rotation = nearest
      snapRotation = true
    }
  }

  return { x, y, scale, rotation, snapCenterX, snapCenterY, snapRotation }
}
