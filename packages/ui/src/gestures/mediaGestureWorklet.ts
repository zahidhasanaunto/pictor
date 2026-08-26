import { type ResolvedMediaConfig } from '@pictor/core'

/**
 * UI-thread twin of `composeMediaGesture` from @pictor/core.
 *
 * DECISION: the same deliberate duplication as `layerGestureWorklet`. Core must
 * stay free of Reanimated and must run in plain Node, so it cannot carry a
 * `'worklet'` directive; but the preview recomputes the transform every frame
 * on the UI thread, which requires one. `media-worklet-parity.test.ts` holds
 * the two implementations together across a grid of inputs, so they cannot
 * drift.
 *
 * Keep this file free of imports beyond types, and of closures over anything
 * but plain numbers and frozen config objects.
 */
export interface MediaWorkletTransform {
  x: number
  y: number
  scale: number
  rotation: number
}

export interface MediaWorkletInput {
  panX: number
  panY: number
  pinch: number
  rotate: number
  focalX: number
  focalY: number
}

export interface MediaWorkletSize {
  width: number
  height: number
}

/** Mirror of core's `mediaFitScale`. */
export function mediaFitScaleUI(
  intrinsic: MediaWorkletSize,
  canvas: MediaWorkletSize,
  fit: 'width' | 'cover' | 'contain',
  rotation: number,
): number {
  'worklet'
  if (intrinsic.width <= 0 || intrinsic.height <= 0) return 1
  if (fit === 'width') return 1
  const w = canvas.width
  const h = canvas.width * (intrinsic.height / intrinsic.width)
  const cos = Math.abs(Math.cos(rotation))
  const sin = Math.abs(Math.sin(rotation))
  const byWidth = canvas.width / (w * cos + h * sin)
  const byHeight = canvas.height / (w * sin + h * cos)
  return fit === 'cover' ? Math.max(byWidth, byHeight) : Math.min(byWidth, byHeight)
}

/** Mirror of core's `mediaPanBounds`. */
export function mediaPanBoundsUI(
  intrinsic: MediaWorkletSize,
  canvas: MediaWorkletSize,
  scale: number,
  rotation: number,
): { minX: number; maxX: number; minY: number; maxY: number } {
  'worklet'
  const w = scale * canvas.width
  const aspect = intrinsic.width > 0 ? intrinsic.height / intrinsic.width : 1
  const h = w * aspect
  const cos = Math.abs(Math.cos(rotation))
  const sin = Math.abs(Math.sin(rotation))
  const boxW = w * cos + h * sin
  const boxH = w * sin + h * cos
  const dx = Math.max(0, (boxW - canvas.width) / (2 * canvas.width))
  const dy = Math.max(0, (boxH - canvas.height) / (2 * canvas.height))
  return { minX: 0.5 - dx, maxX: 0.5 + dx, minY: 0.5 - dy, maxY: 0.5 + dy }
}

/** Mirror of core's `composeMediaGesture`. */
export function composeMediaGestureUI(
  base: MediaWorkletTransform,
  input: MediaWorkletInput,
  canvas: MediaWorkletSize,
  intrinsic: MediaWorkletSize,
  config: ResolvedMediaConfig,
  settle: boolean,
): MediaWorkletTransform {
  'worklet'
  const rotationDelta = config.rotationEnabled ? input.rotate : 0
  const rotation = base.rotation + rotationDelta

  const fit = mediaFitScaleUI(intrinsic, canvas, config.fit, rotation)
  const minScale = fit * config.minScaleFactor
  const maxScale = Math.max(minScale, config.maxScale)

  const requested = base.scale * input.pinch
  let scale: number
  if (settle) {
    scale = Math.min(maxScale, Math.max(minScale, requested))
  } else if (requested < minScale) {
    scale = minScale - (minScale - requested) * config.resistance
  } else if (requested > maxScale) {
    scale = maxScale + (requested - maxScale) * config.resistance
  } else {
    scale = requested
  }

  const aspect = canvas.height / canvas.width
  const ratio = scale / Math.max(base.scale, 1e-9)
  const dx = base.x - input.focalX
  const dy = (base.y - input.focalY) * aspect
  const cos = Math.cos(rotationDelta)
  const sin = Math.sin(rotationDelta)
  const rx = (dx * cos - dy * sin) * ratio
  const ry = (dx * sin + dy * cos) * ratio

  const rawX = input.focalX + rx + input.panX
  const rawY = input.focalY + ry / aspect + input.panY

  const bounds = mediaPanBoundsUI(intrinsic, canvas, scale, rotation)
  let x: number
  let y: number
  if (settle) {
    x = Math.min(bounds.maxX, Math.max(bounds.minX, rawX))
    y = Math.min(bounds.maxY, Math.max(bounds.minY, rawY))
  } else {
    x =
      rawX < bounds.minX
        ? bounds.minX - (bounds.minX - rawX) * config.resistance
        : rawX > bounds.maxX
          ? bounds.maxX + (rawX - bounds.maxX) * config.resistance
          : rawX
    y =
      rawY < bounds.minY
        ? bounds.minY - (bounds.minY - rawY) * config.resistance
        : rawY > bounds.maxY
          ? bounds.maxY + (rawY - bounds.maxY) * config.resistance
          : rawY
  }

  return { x, y, scale, rotation }
}

// ─────────────────────────────────────────────────────────────
// Recognizer lifecycle
// ─────────────────────────────────────────────────────────────

/**
 * Pan, pinch and rotation run simultaneously, and each finalises on its own.
 * Lifting one finger of a two-finger gesture finalises pinch and rotation while
 * the pan recognizer keeps running with the remaining finger — so an
 * interaction must only be considered over once *every* recognizer has
 * finalised. Counting them is what makes two-fingers-to-one continuous instead
 * of ending the gesture early.
 *
 * Pure and worklet-safe so the surface and its tests share one definition.
 */
export function onRecognizerBegin(count: number): { count: number; isFirst: boolean } {
  'worklet'
  const next = Math.max(0, count) + 1
  return { count: next, isFirst: next === 1 }
}

/** Returns `isLast` only when this was the final live recognizer. */
export function onRecognizerEnd(count: number): { count: number; isLast: boolean } {
  'worklet'
  const next = Math.max(0, count - 1)
  return { count: next, isLast: next === 0 && count > 0 }
}
