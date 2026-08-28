/**
 * Pure interaction geometry for the Story **base media** — the bottom photo a
 * Story is composed on top of.
 *
 * This is deliberately separate from `layerGesture.ts`. Overlay layers snap to
 * guides and can be dragged anywhere; base media instead has a composition
 * baseline (the fit), rotation-aware pan bounds derived from how far the photo
 * overhangs the canvas, and rubber-band resistance at those bounds. Sharing one
 * function would mean a config flag deciding which half of the behaviour runs.
 *
 * UNITS. Everything is normalized document space. An image layer's natural
 * width is one document width (see `corePlugin`'s image `measure`), so
 * `Transform.scale` is literally the fraction of canvas width the media spans —
 * which is why fit-to-width is simply `scale = 1`. Intrinsic pixel dimensions
 * are inputs only; they never reach the document.
 */
import { type DocPoint } from './geometry'
import {
  type MediaBackground,
  type MediaFit,
  type ProfileMediaInteraction,
  type Size,
  type Transform,
} from './types'

/** Live recognizer state for one media gesture frame. */
export interface MediaGestureInput {
  /** Cumulative translation since the frame began, in normalized units. */
  pan: { x: number; y: number }
  /** Cumulative pinch factor since the frame began (1 = untouched). */
  scale: number
  /** Cumulative rotation since the frame began, in radians. */
  rotation: number
  /** Gesture centroid as a normalized document point. */
  focal: DocPoint
}

/** No gesture in progress. The value a surface resets to between interactions. */
export const IDLE_MEDIA_INPUT: MediaGestureInput = {
  pan: { x: 0, y: 0 },
  scale: 1,
  rotation: 0,
  focal: { x: 0.5, y: 0.5 },
}

/**
 * How base-media gestures behave, as a host may override them.
 *
 * Every field optional: a profile states only what it wants to differ from the
 * defaults, and {@link resolveMediaConfig} fills the rest.
 */
export interface MediaGestureConfig {
  fit?: MediaFit
  /** Multiplier on the fit scale giving the minimum. 1 pins the fit as floor. */
  minScaleFactor?: number
  maxScale?: number
  rotationEnabled?: boolean
  /** 0 clamps hard at the bounds, 1 applies no resistance at all. */
  resistance?: number
  /** Multiplier applied to the fit scale by a double tap. */
  doubleTapScale?: number
  /** Settle animation duration in ms, for the UI layer to consume. */
  settleMs?: number
}

/** A {@link MediaGestureConfig} with every default filled in. */
export interface ResolvedMediaConfig {
  fit: MediaFit
  minScaleFactor: number
  maxScale: number
  rotationEnabled: boolean
  resistance: number
  doubleTapScale: number
  settleMs: number
}

/**
 * Fit to width by default: a Story is composed around the photo spanning the
 * canvas width, deliberately leaving canvas above/below for landscape media
 * rather than cropping it away.
 */
export const DEFAULT_MEDIA_CONFIG: ResolvedMediaConfig = {
  fit: 'width',
  minScaleFactor: 1,
  maxScale: 8,
  rotationEnabled: true,
  resistance: 0.35,
  doubleTapScale: 2,
  settleMs: 180,
}

/** Fill a partial config with the defaults. */
export function resolveMediaConfig(config?: MediaGestureConfig): ResolvedMediaConfig {
  return { ...DEFAULT_MEDIA_CONFIG, ...config }
}

/**
 * The media config a profile implies.
 *
 * Separate from {@link resolveMediaConfig} because a profile nests its
 * interaction settings and may omit the block entirely, in which case the
 * defaults apply rather than the media tool being unavailable.
 */
export function mediaConfigFromProfile(
  media?: ProfileMediaInteraction,
): ResolvedMediaConfig {
  const d = DEFAULT_MEDIA_CONFIG
  return {
    fit: media?.fit ?? d.fit,
    minScaleFactor: media?.minScaleFactor ?? d.minScaleFactor,
    maxScale: media?.maxScale ?? d.maxScale,
    rotationEnabled: media?.rotationEnabled ?? d.rotationEnabled,
    resistance: media?.resistance ?? d.resistance,
    doubleTapScale: media?.doubleTapScale ?? d.doubleTapScale,
    settleMs: media?.settleMs ?? d.settleMs,
  }
}

// ─────────────────────────────────────────────────────────────
// Derived background
// ─────────────────────────────────────────────────────────────

/**
 * The blurred, darkened fill drawn behind media that does not cover the canvas.
 *
 * Derived from the media itself rather than a colour, so a portrait photo on a
 * story canvas reads as intentional instead of letterboxed.
 */
export const DEFAULT_MEDIA_BACKGROUND: MediaBackground = {
  blur: 0.05,
  darken: 0.25,
  desaturate: 0.35,
}

/** Resolve the background for a profile; `null` when disabled or unset. */
export function mediaBackgroundFromProfile(
  media?: ProfileMediaInteraction,
): MediaBackground | null {
  if (!media || media.background === false || media.background === undefined) return null
  return { ...DEFAULT_MEDIA_BACKGROUND, ...media.background }
}

/**
 * Are two transforms the same to within a pixel-invisible epsilon?
 *
 * Gesture surfaces use this to skip the document write when a gesture settles
 * exactly where it started — a tap, or a drag that returns home — so a
 * no-op interaction leaves no undo entry behind.
 */
export function isSameTransform(a: Transform, b: Transform, epsilon = 1e-6): boolean {
  return (
    Math.abs(a.x - b.x) < epsilon &&
    Math.abs(a.y - b.y) < epsilon &&
    Math.abs(a.scale - b.scale) < epsilon &&
    Math.abs(a.rotation - b.rotation) < epsilon
  )
}

/**
 * Is this the document's base media — the bottom-most layer, and an image?
 *
 * Shared by the renderer (which fills a background only behind base media) and
 * by gesture routing (which must keep the base photo out of overlay
 * hit-testing). Overlay *image* layers are ordinary overlays: eligibility turns
 * on being at the bottom, not on being an image.
 */
export function isBaseImageLayer(
  layers: ReadonlyArray<{ id: string; type: string }>,
  layerId: string,
): boolean {
  const base = layers[0]
  return base !== undefined && base.type === 'image' && base.id === layerId
}

// ─────────────────────────────────────────────────────────────
// Geometry
// ─────────────────────────────────────────────────────────────

/** Media box in document pixels at a given scale, before rotation. */
function mediaBoxPx(intrinsic: Size, canvas: Size, scale: number): Size {
  const width = scale * canvas.width
  const aspect = intrinsic.width > 0 ? intrinsic.height / intrinsic.width : 1
  return { width, height: width * aspect }
}

/** Axis-aligned bounds of a box rotated by `rotation`. */
function rotatedBox(box: Size, rotation: number): Size {
  const cos = Math.abs(Math.cos(rotation))
  const sin = Math.abs(Math.sin(rotation))
  return {
    width: box.width * cos + box.height * sin,
    height: box.width * sin + box.height * cos,
  }
}

/**
 * Scale that places the media against the canvas for the given fit.
 *
 * `width` is exactly 1 — the media spans the canvas width by definition of the
 * natural size — and is unaffected by rotation, because fitting to width is a
 * statement about the media, not about its bounding box.
 */
export function mediaFitScale(
  intrinsic: Size,
  canvas: Size,
  fit: MediaFit,
  rotation = 0,
): number {
  if (intrinsic.width <= 0 || intrinsic.height <= 0) return 1
  if (fit === 'width') return 1
  const unit = rotatedBox(mediaBoxPx(intrinsic, canvas, 1), rotation)
  const byWidth = canvas.width / unit.width
  const byHeight = canvas.height / unit.height
  return fit === 'cover' ? Math.max(byWidth, byHeight) : Math.min(byWidth, byHeight)
}

/** The transform a freshly placed photo starts at: fitted and centred. */
export function initialMediaTransform(
  intrinsic: Size,
  canvas: Size,
  config: ResolvedMediaConfig,
): Transform {
  return {
    x: 0.5,
    y: 0.5,
    scale: mediaFitScale(intrinsic, canvas, config.fit),
    rotation: 0,
  }
}

/** The scale range a gesture may reach, derived from the fit and the config. */
export interface MediaScaleLimits {
  min: number
  max: number
}

/** Scale range for the current fit; the fit is the floor by default. */
export function mediaScaleLimits(
  intrinsic: Size,
  canvas: Size,
  config: ResolvedMediaConfig,
  rotation = 0,
): MediaScaleLimits {
  const fit = mediaFitScale(intrinsic, canvas, config.fit, rotation)
  const min = fit * config.minScaleFactor
  return { min, max: Math.max(min, config.maxScale) }
}

/**
 * How far media may be moved, in normalized document units.
 *
 * Currently the full 0..1 on both axes — media is freely positionable, and
 * pinning it to keep the canvas covered was measured to feel like the photo
 * fighting the finger.
 */
export interface MediaPanBounds {
  minX: number
  maxX: number
  minY: number
  maxY: number
}

/**
 * Legal anchor positions for the base media.
 *
 * Story media is **freely positionable**, not a crop. The anchor may sit
 * anywhere on the canvas, so a one-finger drag tracks the finger in both axes
 * for its whole travel — the same feel as dragging any other layer.
 *
 * This is the whole reason the derived backdrop exists: the media is never
 * obliged to cover the canvas, so there is no gap to protect against and no
 * reason to constrain it to one. Two earlier models both got this wrong by
 * treating the media as a crop that must cover:
 *
 * - `max(0, box - canvas)` pinned *both* axes at the Story default, because
 *   fit-to-width makes the media exactly the canvas width and shorter than its
 *   height. Every drag was rubber-band that sprang back.
 * - `|box - canvas|` freed the short axis but still pinned the one the media
 *   matches exactly, so sideways drags did nothing and the photo fought the
 *   finger diagonally.
 *
 * Keeping the anchor on the canvas is the one limit worth having: it means the
 * media can always be dragged back, however far it has been pushed.
 */
export function mediaPanBounds(
  _intrinsic: Size,
  _canvas: Size,
  _scale: number,
  _rotation = 0,
): MediaPanBounds {
  return { minX: 0, maxX: 1, minY: 0, maxY: 1 }
}

/** Rubber-band a value past a limit instead of stopping dead at it. */
function resist(raw: number, min: number, max: number, resistance: number): number {
  if (raw < min) return min - (min - raw) * resistance
  if (raw > max) return max + (raw - max) * resistance
  return raw
}

function clamp(raw: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, raw))
}

/**
 * Compose pan, focal pinch and rotation for the base media.
 *
 * Scale and rotation happen **about the gesture focal point**, so the document
 * point under the fingers stays under them, then the pan is applied and the
 * result is held to the pan bounds. `settle` switches from the live feel
 * (rubber-band past the limits) to the committed value (hard clamp).
 */
export function composeMediaGesture(
  base: Transform,
  input: MediaGestureInput,
  canvas: Size,
  intrinsic: Size,
  config: ResolvedMediaConfig,
  settle = false,
): Transform {
  const rotationDelta = config.rotationEnabled ? input.rotation : 0
  const rotation = base.rotation + rotationDelta

  const limits = mediaScaleLimits(intrinsic, canvas, config, rotation)
  const requested = base.scale * input.scale
  const scale = settle
    ? clamp(requested, limits.min, limits.max)
    : resist(requested, limits.min, limits.max, config.resistance)

  // work in document-width units so the rotation is a true rotation
  const aspect = canvas.height / canvas.width
  const ratio = scale / Math.max(base.scale, 1e-9)
  const dx = base.x - input.focal.x
  const dy = (base.y - input.focal.y) * aspect
  const cos = Math.cos(rotationDelta)
  const sin = Math.sin(rotationDelta)
  const rx = (dx * cos - dy * sin) * ratio
  const ry = (dx * sin + dy * cos) * ratio

  const rawX = input.focal.x + rx + input.pan.x
  const rawY = input.focal.y + ry / aspect + input.pan.y

  const bounds = mediaPanBounds(intrinsic, canvas, scale, rotation)
  return {
    ...base,
    scale,
    rotation,
    x: settle
      ? clamp(rawX, bounds.minX, bounds.maxX)
      : resist(rawX, bounds.minX, bounds.maxX, config.resistance),
    y: settle
      ? clamp(rawY, bounds.minY, bounds.maxY)
      : resist(rawY, bounds.minY, bounds.maxY, config.resistance),
  }
}

/**
 * Start a new gesture frame from the transform currently on screen.
 *
 * Called whenever the pointer count changes: Gesture Handler restarts its
 * cumulative values when a finger lands or lifts, so the frame must restart
 * with it. Because the base is the live transform and the deltas reset to
 * identity, the composed result is unchanged at the moment of the re-base —
 * which is what stops two fingers going to one from jumping.
 */
export function rebaseMediaGesture(
  current: Transform,
  focal: DocPoint,
): { base: Transform; input: MediaGestureInput } {
  return {
    base: { ...current },
    input: { pan: { x: 0, y: 0 }, scale: 1, rotation: 0, focal: { ...focal } },
  }
}

/**
 * Double-tap toggle: zoom about the tapped point when sitting at the fit,
 * otherwise return to the initial fit. Returning all the way is deliberate —
 * a predictable "back to where I started" beats a proportional step.
 */
export function doubleTapMediaTransform(
  current: Transform,
  canvas: Size,
  intrinsic: Size,
  config: ResolvedMediaConfig,
  focal: DocPoint,
): Transform {
  const fit = mediaFitScale(intrinsic, canvas, config.fit, current.rotation)
  const limits = mediaScaleLimits(intrinsic, canvas, config, current.rotation)
  const atFit = Math.abs(current.scale - fit) <= Math.max(fit, 1) * 0.01

  if (!atFit) {
    return { ...current, x: 0.5, y: 0.5, scale: fit }
  }

  const target = clamp(fit * config.doubleTapScale, limits.min, limits.max)
  return composeMediaGesture(
    current,
    { pan: { x: 0, y: 0 }, scale: target / Math.max(current.scale, 1e-9), rotation: 0, focal },
    canvas,
    intrinsic,
    config,
    true,
  )
}
