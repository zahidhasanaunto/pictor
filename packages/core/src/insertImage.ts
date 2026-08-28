import { createId } from './id'
import {
  type Command,
  type ImageLayerData,
  type Layer,
  type Size,
  type Transform,
} from './types'

/**
 * Inserting photos into a document as ordinary image overlays.
 *
 * Pure: it builds layers and the commands that add them, and touches no store.
 * That keeps insertion usable headlessly, and keeps the host's picker — which
 * needs permissions and platform normalization — outside the library entirely.
 *
 * No new layer type. An image layer above the base is already a first-class
 * direct-manipulation layer: `STORY_PROFILE`'s `movableTypes` includes `'image'`
 * and the base is excluded by *index 0 and type*, not by type. So an inserted
 * photo can already be panned, pinched, rotated, snapped, selected, reordered,
 * duplicated and deleted with no further work.
 *
 * @experimental
 */

/**
 * A decoded source the host has already normalized, ready to insert.
 *
 * @experimental
 */
export interface InsertableImage {
  /** Whatever the renderer can resolve — a URI, a `{ uri }`, a Metro asset id. */
  source: unknown
  /** Decoded pixel size. Only a hint: the renderer uses the real decoded size. */
  intrinsic: Size
}

/**
 * How an inserted photo is presented.
 *
 * Library configuration rather than a constant inside a panel, so a host can
 * change the presentation without forking the UI — and `transform` overrides
 * the lot for a host that wants to place photos its own way.
 *
 * @experimental
 */
export interface InsertImageOptions {
  /** Width as a fraction of the canvas width. */
  width?: number
  /** Offset per additional photo, so a multi-select does not stack exactly. */
  cascade?: number
  /** How many photos may step before the cascade wraps back to the centre. */
  cascadeLimit?: number
  /** Overrides any computed placement. Merged over the default transform. */
  transform?: Partial<Transform>
}

/**
 * Defaults for inserted photos.
 *
 * `width` 0.62 is a choice, not a measurement: large enough to be the subject
 * of the composition, small enough that the Story around it still reads. It is
 * a fraction of the canvas *width*, which is also the layer's natural width in
 * document units — so it lands directly in `Transform.scale`.
 *
 * @experimental
 */
export const DEFAULT_INSERT_IMAGE: Required<Omit<InsertImageOptions, 'transform'>> = {
  width: 0.62,
  cascade: 0.045,
  cascadeLimit: 6,
}

/** Widest and narrowest an inserted photo may start at. */
const MIN_WIDTH = 0.05
const MAX_WIDTH = 4

const clamp = (v: number, lo: number, hi: number) =>
  Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : lo

/**
 * A usable intrinsic size, whatever the metadata claimed.
 *
 * Decoded metadata is not trustworthy — a zero, a negative, a `NaN` from a
 * partially-read header, or an absurd dimension all reach here. Aspect is
 * preserved when it can be; when it cannot, a square is the honest fallback,
 * and the renderer replaces the hint with the real decoded size once the
 * image loads anyway.
 *
 * @experimental
 */
export function sanitizeIntrinsic(intrinsic: Size | undefined): Size {
  const width = intrinsic?.width
  const height = intrinsic?.height
  const ok = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0
  if (!ok(width) || !ok(height)) return { width: 1, height: 1 }
  // A ratio beyond this is a panorama or corrupt metadata; either way, placing
  // a layer from it produces something unusable rather than merely unusual.
  const ratio = width / height
  if (ratio > 100) return { width: 100, height: 1 }
  if (ratio < 0.01) return { width: 1, height: 100 }
  return { width, height }
}

/** Where the nth photo of an insertion sits, stepping down-right from centre. */
function cascadeOffset(index: number, step: number, limit: number): { x: number; y: number } {
  if (index <= 0 || step === 0) return { x: 0, y: 0 }
  // Wraps rather than marching off-canvas: with a large multi-select the later
  // photos come back toward the middle instead of piling up in a corner.
  const n = ((index - 1) % Math.max(1, limit)) + 1
  return { x: n * step, y: n * step }
}

/**
 * One image layer, sized from its decoded aspect and centred.
 *
 * Aspect needs no arithmetic here: the renderer derives a layer's natural
 * height from its intrinsic size, so setting the scale to the desired *width*
 * fraction preserves the source proportions by construction.
 *
 * Takes no document: every value it produces is normalized — a fraction of the
 * canvas — so the canvas size genuinely is not needed. An earlier draft passed
 * one "for the future", which is a parameter that lies about what it does.
 *
 * @experimental
 */
export function createImageLayer(
  image: InsertableImage,
  options: InsertImageOptions & { index?: number; id?: string } = {},
): Layer {
  const width = clamp(options.width ?? DEFAULT_INSERT_IMAGE.width, MIN_WIDTH, MAX_WIDTH)
  const cascade = options.cascade ?? DEFAULT_INSERT_IMAGE.cascade
  const limit = options.cascadeLimit ?? DEFAULT_INSERT_IMAGE.cascadeLimit
  const offset = cascadeOffset(options.index ?? 0, cascade, limit)

  const data: ImageLayerData = {
    source: image.source,
    intrinsic: sanitizeIntrinsic(image.intrinsic),
    color: { adjustments: {} },
  }

  return {
    id: options.id ?? createId('img'),
    type: 'image',
    transform: {
      x: 0.5 + offset.x,
      y: 0.5 + offset.y,
      scale: width,
      rotation: 0,
      ...options.transform,
    },
    opacity: 1,
    blendMode: 'normal',
    data,
  }
}

/**
 * Layers for a whole picker result, cascaded so none hides another exactly.
 *
 * @experimental
 */
export function createImageLayers(
  images: readonly InsertableImage[],
  options: InsertImageOptions = {},
): Layer[] {
  return images.map((image, index) => createImageLayer(image, { ...options, index }))
}

/**
 * How an insertion lands in history.
 *
 * @experimental
 */
export interface InsertImageTransaction {
  /**
   * One undo entry for the whole insertion, or one per photo.
   *
   * True by default: a picker result is one user action, so undo should take
   * back what they did rather than one photo at a time.
   */
  batch?: boolean
  /** Batch label, for debugging history. */
  label?: string
}

/**
 * The commands that insert prepared layers.
 *
 * Selection is not a command — it is ephemeral store state, deliberately
 * outside history so undo never surprises you by re-selecting — so the caller
 * selects the layer it wants from the ids it already holds.
 *
 * @experimental
 */
export function insertImageCommands(
  layers: readonly Layer[],
  { batch = true, label = 'add-photos' }: InsertImageTransaction = {},
): Command[] {
  const adds: Command[] = layers.map((layer) => ({ type: 'layer/add', layer }))
  if (!batch || layers.length === 0) return adds
  return [{ type: 'history/beginBatch', label }, ...adds, { type: 'history/endBatch' }]
}
