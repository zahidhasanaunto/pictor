/**
 * Pure interaction geometry for direct manipulation of a layer.
 *
 * Everything here is normalized document space and free of React, React Native
 * and Skia, so the whole gesture model is unit-testable in plain Node — the UI
 * package only wires Gesture Handler to these functions.
 *
 * UNITS. `Transform.x` is 0..1 of document *width* and `Transform.y` is 0..1 of
 * document *height*. Those are different physical scales, so any rotation or
 * distance must first be converted into a common unit. Every function that
 * needs one takes `aspect` = documentHeight / documentWidth and works in
 * document-width units internally.
 */
import { type DocPoint } from './geometry'
import { type ProfileLayerInteraction, type Transform } from './types'

/** Live recognizer state for one gesture frame. */
export interface LayerGestureInput {
  /** Cumulative translation since the frame began, in normalized units. */
  pan: { x: number; y: number }
  /** Cumulative pinch factor since the frame began (1 = untouched). */
  scale: number
  /** Cumulative rotation since the frame began, in radians. */
  rotation: number
  /** Gesture centroid as a normalized document point. */
  focal: DocPoint
}

/** No gesture in progress. What a surface reports between interactions. */
export const IDLE_GESTURE_INPUT: LayerGestureInput = {
  pan: { x: 0, y: 0 },
  scale: 1,
  rotation: 0,
  focal: { x: 0.5, y: 0.5 },
}

/** Which guides are currently engaged. Drives both snapping and the overlay. */
export interface LayerSnapState {
  centerX: boolean
  centerY: boolean
  rotation: boolean
}

/** Nothing snapped — no guide should be drawn. */
export const NO_SNAP: LayerSnapState = { centerX: false, centerY: false, rotation: false }

/** How overlay-layer gestures behave. Every field optional; see {@link resolveLayerGestureConfig}. */
export interface LayerGestureConfig {
  minScale?: number
  maxScale?: number
  rotationEnabled?: boolean
  /** Snap distance to the centre guide, normalized. `false` disables. */
  centerSnap?: number | false
  /** Distance that must be exceeded to break an engaged centre snap. */
  centerSnapRelease?: number
  /** Snap distance to the nearest right angle, radians. `false` disables. */
  rotationSnap?: number | false
  /** Angle that must be exceeded to break an engaged rotation snap. */
  rotationSnapRelease?: number
  /**
   * How far past min/max scale the layer may stretch while fingers are down.
   * 0 clamps hard, 1 applies no resistance at all.
   */
  scaleResistance?: number
}

/** A {@link LayerGestureConfig} with every default filled in. */
export interface ResolvedLayerGestureConfig {
  minScale: number
  maxScale: number
  rotationEnabled: boolean
  centerSnap: number | false
  centerSnapRelease: number
  rotationSnap: number | false
  rotationSnapRelease: number
  scaleResistance: number
}

const DEG = Math.PI / 180

/**
 * Defaults tuned against the Instagram study (docs/research/story-editor-ux.md):
 * a tight centre snap with a wider release so an engaged guide does not
 * flicker, and right-angle rotation snapping.
 */
export const DEFAULT_LAYER_GESTURE_CONFIG: ResolvedLayerGestureConfig = {
  minScale: 0.05,
  maxScale: 12,
  rotationEnabled: true,
  centerSnap: 0.012,
  centerSnapRelease: 0.03,
  rotationSnap: 5 * DEG,
  rotationSnapRelease: 9 * DEG,
  scaleResistance: 0.35,
}

/** Fill a partial config with the defaults. */
export function resolveLayerGestureConfig(
  config?: LayerGestureConfig,
): ResolvedLayerGestureConfig {
  return { ...DEFAULT_LAYER_GESTURE_CONFIG, ...config }
}

/** Whether a layer belongs to the profile's direct-manipulation surface. */
export function isDirectManipulationLayer(
  layer: { id: string; type: string },
  layerIndex: number,
  layers?: ProfileLayerInteraction,
): boolean {
  if (layers?.excludeBaseImage && layerIndex === 0 && layer.type === 'image') return false
  return !layers?.movableTypes || layers.movableTypes.includes(layer.type)
}

/**
 * Map a profile's `interaction.layers` block onto the resolved gesture config.
 * The profile keeps snapping as on/off booleans with separate numeric
 * thresholds; the gesture model wants one `number | false` per axis.
 */
export function layerGestureConfigFromProfile(
  layers?: ProfileLayerInteraction,
): ResolvedLayerGestureConfig {
  const d = DEFAULT_LAYER_GESTURE_CONFIG
  return {
    minScale: layers?.minScale ?? d.minScale,
    maxScale: layers?.maxScale ?? d.maxScale,
    rotationEnabled: layers?.rotationEnabled ?? d.rotationEnabled,
    centerSnap:
      layers?.centerSnap === false ? false : (layers?.centerSnapThreshold ?? d.centerSnap),
    centerSnapRelease: layers?.centerSnapRelease ?? d.centerSnapRelease,
    rotationSnap:
      layers?.rotationSnap === false
        ? false
        : (layers?.rotationSnapThreshold ?? d.rotationSnap),
    rotationSnapRelease: layers?.rotationSnapRelease ?? d.rotationSnapRelease,
    scaleResistance: layers?.scaleResistance ?? d.scaleResistance,
  }
}

/** Resolve the drag-to-delete target for a profile (`false` disables it). */
export function deleteTargetFromProfile(
  layers?: ProfileLayerInteraction,
): DeleteTarget | null {
  if (layers?.deleteTarget === false) return null
  return layers?.deleteTarget ?? DEFAULT_DELETE_TARGET
}

/** Rubber-band a value past a limit instead of stopping dead at it. */
export function resistScale(
  raw: number,
  min: number,
  max: number,
  resistance: number,
): number {
  if (raw < min) return min - (min - raw) * resistance
  if (raw > max) return max + (raw - max) * resistance
  return raw
}

/** Constrain a scale to its configured range. */
export function clampScale(raw: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, raw))
}

/**
 * A value after snapping, and whether it snapped.
 *
 * The flag is separate because the *guide* is drawn from it: a value that
 * happens to equal the centre is not the same as one being held there.
 */
export interface SnapOutcome {
  value: number
  snapped: boolean
}

/**
 * Snap with hysteresis: engage inside `engage`, but once engaged stay engaged
 * until `release` is exceeded. `release` should be the wider of the two, which
 * is what stops a guide flickering when a finger trembles on the threshold.
 */
export function snapWithHysteresis(
  value: number,
  target: number,
  engage: number,
  release: number,
  wasSnapped: boolean,
): SnapOutcome {
  const distance = Math.abs(value - target)
  const threshold = wasSnapped ? Math.max(engage, release) : engage
  if (distance <= threshold + 1e-9) return { value: target, snapped: true }
  return { value, snapped: false }
}

/** Nearest multiple of 90°, the angles Instagram snaps to. */
export function nearestRightAngle(rotation: number): number {
  const step = Math.PI / 2
  return Math.round(rotation / step) * step
}

/**
 * The transform a gesture produces, plus which guides to show.
 *
 * Returned together because they are computed together — deriving the guides
 * separately would mean snapping twice and risking disagreement.
 */
export interface ComposeResult {
  transform: Transform
  snap: LayerSnapState
}

/**
 * Compose pan, focal pinch and rotation into one transform.
 *
 * The layer is scaled and rotated **about the gesture focal point**, so the
 * document point under the fingers stays under the fingers, then translated by
 * the pan. Snapping is applied afterwards and reported so the UI can show the
 * matching guide.
 *
 * `settle` switches from the live feel (rubber-band past the scale limits) to
 * the committed value (hard clamp) — call it with `settle: true` when the
 * gesture ends.
 */
export function composeLayerGesture(
  base: Transform,
  input: LayerGestureInput,
  aspect: number,
  config: ResolvedLayerGestureConfig,
  previous: LayerSnapState = NO_SNAP,
  settle = false,
): ComposeResult {
  const requested = base.scale * input.scale
  const scale = settle
    ? clampScale(requested, config.minScale, config.maxScale)
    : resistScale(requested, config.minScale, config.maxScale, config.scaleResistance)
  const ratio = scale / Math.max(base.scale, 1e-9)
  const rotationDelta = config.rotationEnabled ? input.rotation : 0

  // Work in document-width units so the rotation is a true rotation.
  const dx = base.x - input.focal.x
  const dy = (base.y - input.focal.y) * aspect
  const cos = Math.cos(rotationDelta)
  const sin = Math.sin(rotationDelta)
  const rx = (dx * cos - dy * sin) * ratio
  const ry = (dx * sin + dy * cos) * ratio

  let x = input.focal.x + rx + input.pan.x
  let y = input.focal.y + ry / aspect + input.pan.y
  let rotation = base.rotation + rotationDelta

  const snap: LayerSnapState = { ...NO_SNAP }

  if (config.centerSnap !== false) {
    const sx = snapWithHysteresis(x, 0.5, config.centerSnap, config.centerSnapRelease, previous.centerX)
    x = sx.value
    snap.centerX = sx.snapped
    const sy = snapWithHysteresis(y, 0.5, config.centerSnap, config.centerSnapRelease, previous.centerY)
    y = sy.value
    snap.centerY = sy.snapped
  }

  if (config.rotationSnap !== false && config.rotationEnabled) {
    const sr = snapWithHysteresis(
      rotation,
      nearestRightAngle(rotation),
      config.rotationSnap,
      config.rotationSnapRelease,
      previous.rotation,
    )
    rotation = sr.value
    snap.rotation = sr.snapped
  }

  return {
    transform: { ...base, x, y, scale, rotation },
    snap,
  }
}

/**
 * Start a new gesture frame from the transform currently on screen.
 *
 * Called whenever the pointer count changes. Gesture Handler restarts its
 * cumulative pan/scale/rotation values when a finger lands or lifts, so the
 * frame must restart with it — re-basing here is what keeps the layer from
 * jumping as fingers come and go. Because the base is the live transform and
 * the deltas reset to identity, the composed result is unchanged at the moment
 * of the re-base.
 */
export function rebaseGesture(current: Transform, focal: DocPoint): {
  base: Transform
  input: LayerGestureInput
} {
  return {
    base: { ...current },
    input: { pan: { x: 0, y: 0 }, scale: 1, rotation: 0, focal: { ...focal } },
  }
}

// ─────────────────────────────────────────────────────────────
// Drag to delete
// ─────────────────────────────────────────────────────────────

/** A circular drop target in normalized document coordinates. */
export interface DeleteTarget {
  x: number
  y: number
  /** Radius in document-WIDTH units. */
  radius: number
}

/** Bottom-centre target, matching the placement observed in the study. */
export const DEFAULT_DELETE_TARGET: DeleteTarget = { x: 0.5, y: 0.88, radius: 0.11 }

/**
 * Is the drag point over the delete target? Distance is measured in
 * document-width units so the target is a true circle on screen.
 */
export function isOverDeleteTarget(
  point: DocPoint,
  target: DeleteTarget,
  aspect: number,
): boolean {
  const dx = point.x - target.x
  const dy = (point.y - target.y) * aspect
  return Math.hypot(dx, dy) <= target.radius
}

/**
 * Whether this profile draws selection chrome (dashed outline and handles).
 *
 * A profile that says nothing gets chrome, which is why the Post editor shows
 * it. A direct-manipulation profile such as Story sets
 * `interaction.layers.selectionChrome: false`: there is no selected-then-act
 * step to visualise, and handles on the base photo would be misleading.
 *
 * Separate from the render-time rule in `@pictor-sdk/skia`, which additionally
 * suppresses chrome on export — this answers only "does this editor use
 * chrome at all", which is a profile question and so belongs in core.
 */
export function selectionChromeEnabled(profile: {
  interaction?: { layers?: ProfileLayerInteraction }
}): boolean {
  return profile.interaction?.layers?.selectionChrome !== false
}
