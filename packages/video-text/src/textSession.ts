import type { TextLayerData, TextSpan } from '@pictor-sdk/core'
import { MIN_CLIP_MICROS, VIDEO_IDENTITY, createVideoId } from '@pictor-sdk/video-core'
import type { Micros, VideoOverlay, VideoTransform } from '@pictor-sdk/video-core'
import { validateTextOverlayData } from './textData'

/**
 * Text overlays as data and as patches, never as new reducer branches.
 *
 * ## Why there is no text command
 *
 * Because the command set is closed, and `overlay/add`, `overlay/patch`,
 * `overlay/move`, `overlay/trim` and `overlay/remove` already exist. Every
 * function here returns a *payload* for one of those. That is not a stylistic
 * preference: it is what makes text edits undoable without any of undo, redo,
 * batching or serialization being taught about text.
 *
 * So the whole of "add, edit, restyle, retime, duplicate and delete text" is
 * data shaping plus the commands the timeline already had.
 *
 * ## What it refuses
 *
 * Blank text, at both ends of the lifecycle. An overlay with nothing in it is
 * invisible, still selectable, and survives save and reopen — a bug that looks
 * like the editor losing work. Creation throws and editing throws, rather than
 * quietly producing one.
 *
 * @experimental
 */

/**
 * How long a new text overlay lasts, in microseconds.
 *
 * Three seconds: long enough to read a short line at a glance, short enough
 * that dropping one onto a clip does not bury it. A caller with a better idea
 * passes `durationUs`.
 *
 * @experimental
 */
export const DEFAULT_TEXT_DURATION_US = 3_000_000

/** The default face, size and colour of a new overlay. @experimental */
export const DEFAULT_TEXT_SPAN: Omit<TextSpan, 'text'> = {
  fontFamily: 'System',
  // A fraction of document width, like every other spatial value here, so the
  // same document renders identically at preview and at export resolution.
  fontSize: 0.08,
  fontWeight: 700,
  color: '#ffffff',
}

/**
 * The keys that were actually given, without the ones explicitly set undefined.
 *
 * Spreading `{ fontSize: undefined }` over a default replaces it with
 * `undefined` rather than falling back to it, which produced a span the
 * renderer's own validator rejected — from a caller that had simply not set a
 * size.
 */
function defined<T extends object>(value: T | undefined): Partial<T> {
  if (!value) return {}
  const out: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(value)) {
    if (item !== undefined) out[key] = item
  }
  return out as Partial<T>
}

/** Nothing a reader could see. @experimental */
export function isBlankText(text: string): boolean {
  return text.trim().length === 0
}

/** @experimental */
export interface CreateTextOverlayInput {
  /** Where it appears, in project time. */
  start: Micros
  text: string
  durationUs?: Micros
  align?: TextLayerData['align']
  /** Fraction of document width the paragraph may occupy before wrapping. */
  maxWidth?: number
  span?: Partial<Omit<TextSpan, 'text'>>
}

/**
 * A new text overlay, centred and ready to be dragged.
 *
 * Centred at full opacity and identity scale on purpose: a new overlay that
 * needed positioning before it could be seen would make "add text" feel like it
 * had failed.
 *
 * @experimental
 */
export function createTextOverlay(input: CreateTextOverlayInput): VideoOverlay {
  if (isBlankText(input.text)) {
    throw new Error('@pictor-sdk/video-text: refusing to create a text overlay from blank text')
  }
  const data: TextLayerData = {
    spans: [{ ...DEFAULT_TEXT_SPAN, ...defined(input.span), text: input.text }],
    align: input.align ?? 'center',
    maxWidth: input.maxWidth ?? 0.8,
  }
  return {
    id: createVideoId('text'),
    type: 'text',
    start: Math.max(0, Math.round(input.start)),
    duration: Math.max(MIN_CLIP_MICROS, Math.round(input.durationUs ?? DEFAULT_TEXT_DURATION_US)),
    // The shared identity, not a second copy of the same four numbers.
    transform: { ...VIDEO_IDENTITY },
    opacity: 1,
    data: data as unknown as VideoOverlay['data'],
  }
}

/**
 * The overlay's text data, or `null` if it is not text or not valid.
 *
 * `null` rather than a throw, because the caller is usually rendering a list and
 * a host may hand back anything a JSON round trip produced. Validation is
 * `validateTextOverlayData` — the same check the renderer applies, so a payload
 * this accepts is one the renderer will draw.
 *
 * @experimental
 */
export function readTextData(overlay: VideoOverlay): TextLayerData | null {
  if (overlay.type !== 'text') return null
  const result = validateTextOverlayData(overlay.data)
  return result.ok ? result.data : null
}

function requireData(overlay: VideoOverlay): TextLayerData {
  const data = readTextData(overlay)
  if (data === null) {
    throw new Error('@pictor-sdk/video-text: this overlay carries no valid text data')
  }
  return data
}

type OverlayPatch = Partial<Omit<VideoOverlay, 'id' | 'type'>>

const asPatch = (data: TextLayerData): OverlayPatch => ({
  data: data as unknown as VideoOverlay['data'],
})

/**
 * New words, same styling.
 *
 * Replaces the text of the first span and drops the rest. Multi-span editing is
 * a richer feature than this slice has UI for, and silently keeping trailing
 * spans would make the overlay read differently from what the editor showed.
 *
 * @experimental
 */
export function withText(overlay: VideoOverlay, text: string): OverlayPatch {
  if (isBlankText(text)) {
    throw new Error('@pictor-sdk/video-text: refusing to blank a text overlay')
  }
  const data = requireData(overlay)
  const first = data.spans[0]!
  return asPatch({ ...data, spans: [{ ...first, text }] })
}

/** Font, size, weight, colour, spacing — any subset. @experimental */
export function withSpanStyle(
  overlay: VideoOverlay,
  style: Partial<Omit<TextSpan, 'text'>>,
): OverlayPatch {
  const data = requireData(overlay)
  const given = defined(style)
  return asPatch({ ...data, spans: data.spans.map((span) => ({ ...span, ...given })) })
}

/** @experimental */
export function withAlign(overlay: VideoOverlay, align: TextLayerData['align']): OverlayPatch {
  return asPatch({ ...requireData(overlay), align })
}

/** @experimental */
export function withMaxWidth(overlay: VideoOverlay, maxWidth: number): OverlayPatch {
  const clamped = Math.min(1, Math.max(0.05, maxWidth))
  return asPatch({ ...requireData(overlay), maxWidth: clamped })
}

/** @experimental */
/**
 * Where an overlay sits, as a patch.
 *
 * The sibling of {@link withAlign}, {@link withMaxWidth} and
 * {@link withDecoration}, and it was missing: every other facet of a text
 * overlay could be changed through this module, but placement could only be
 * changed by writing `transform` onto the object. That left a host assembling
 * the one field the library is supposed to own — and a host that assembles
 * placement is a host that has become a second implementation of it.
 *
 * Values are clamped to what `checkTransform` accepts, so a patch produced here
 * cannot make a document fail its own validation: placement within ±3 of the
 * normalised canvas, a positive finite scale, and a finite rotation. Nothing
 * narrower is imposed — text half off the frame is a composition the format
 * allows.
 *
 * @experimental
 */
export interface OverlayPlacement {
  /** Centre, 0..1 of the canvas. */
  x: number
  y: number
  /** Multiplier on the item's natural size. */
  scale: number
  /** Radians. */
  rotation: number
  flipX?: boolean
  flipY?: boolean
}

const PLACEMENT_BOUND = 3
const MIN_PLACEMENT_SCALE = 1e-4

const finiteOr = (value: number, fallback: number) =>
  Number.isFinite(value) ? value : fallback
const clampPlacement = (value: number) =>
  value < -PLACEMENT_BOUND ? -PLACEMENT_BOUND : value > PLACEMENT_BOUND ? PLACEMENT_BOUND : value

/** @experimental */
export function placeOverlay(overlay: VideoOverlay, placement: OverlayPlacement): OverlayPatch {
  const current = overlay.transform
  const next: VideoTransform = {
    x: clampPlacement(finiteOr(placement.x, current.x)),
    y: clampPlacement(finiteOr(placement.y, current.y)),
    scale: Math.max(MIN_PLACEMENT_SCALE, finiteOr(placement.scale, current.scale)),
    rotation: finiteOr(placement.rotation, current.rotation),
  }
  if (placement.flipX !== undefined) next.flipX = placement.flipX
  if (placement.flipY !== undefined) next.flipY = placement.flipY
  return { transform: next }
}

/** @experimental */
export interface DecorationInput {
  /** `null` removes it. Omitting it leaves it alone. */
  fill?: TextLayerData['fill'] | null
  stroke?: TextLayerData['stroke'] | null
  shadow?: TextLayerData['shadow'] | null
}

/**
 * Fill, stroke and shadow — set, changed, or explicitly removed.
 *
 * `null` removes and omission leaves alone, because the two have to be told
 * apart. A patch that merged `undefined` would keep the old decoration while
 * the caller believed it had cleared it.
 *
 * @experimental
 */
export function withDecoration(overlay: VideoOverlay, input: DecorationInput): OverlayPatch {
  const data = requireData(overlay)
  const next: TextLayerData = { ...data }
  if (input.fill !== undefined) {
    if (input.fill === null) delete next.fill
    else next.fill = input.fill
  }
  if (input.stroke !== undefined) {
    if (input.stroke === null) delete next.stroke
    else next.stroke = input.stroke
  }
  if (input.shadow !== undefined) {
    if (input.shadow === null) delete next.shadow
    else next.shadow = input.shadow
  }
  return asPatch(next)
}

/**
 * A payload for `overlay/trim`, clamped the way the reducer would clamp it.
 *
 * Clamped here as well so the caller can show the value it is about to commit —
 * a handle that draws past a limit the reducer will refuse is a drag that snaps
 * back on release.
 *
 * @experimental
 */
export function retimeOverlay(
  overlay: VideoOverlay,
  timing: { start?: Micros; duration?: Micros },
): { start: Micros; duration: Micros } {
  const start = timing.start === undefined ? overlay.start : Math.max(0, Math.round(timing.start))
  const duration =
    timing.duration === undefined
      ? overlay.duration
      : Math.max(MIN_CLIP_MICROS, Math.round(timing.duration))
  return { start, duration }
}

/**
 * A copy, offset so it does not hide under the original.
 *
 * Composed rather than added to the command set, exactly as `duplicate` is for
 * clips: a new id and an `overlay/add`.
 *
 * @experimental
 */
export function duplicateTextOverlay(overlay: VideoOverlay, offsetUs = 0): VideoOverlay {
  return {
    ...overlay,
    id: createVideoId('text'),
    start: Math.max(0, overlay.start + Math.round(offsetUs)),
  }
}
