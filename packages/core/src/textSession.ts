import { createId } from './id'
import { type EditorProfile, type Layer, type TextLayerData, type TextSpan } from './types'

/**
 * Pure decisions behind a text-editing session.
 *
 * Everything here is renderer-free and React-free (invariant 5), so the rules
 * that decide whether a session edits or creates, and whether a draft survives,
 * are testable in plain Node — which is where their correctness actually
 * matters, since they decide what lands in history.
 *
 * @experimental
 */

/** Normalized text sizes: a fraction of document width, never pixels. */
export const MIN_TEXT_SIZE = 0.02
export const MAX_TEXT_SIZE = 0.28
export const DEFAULT_TEXT_SIZE = 0.08

/** Where a fresh Story text layer lands: centred, slightly above the middle. */
const DRAFT_Y = 0.42
const DRAFT_MAX_WIDTH = 0.86

/** Hold a text size inside the normalized range. */
export function clampTextSize(size: number): number {
  if (!Number.isFinite(size)) return size === Number.POSITIVE_INFINITY ? MAX_TEXT_SIZE : DEFAULT_TEXT_SIZE
  return Math.min(MAX_TEXT_SIZE, Math.max(MIN_TEXT_SIZE, size))
}

/** The first span, which the default composer styles as a whole. */
export function textSpanOf(data: TextLayerData): TextSpan | undefined {
  return data.spans[0]
}

/** The layer's text as one string, as the input shows it. */
export function textValueOf(data: TextLayerData): string {
  return data.spans.map((span) => span.text).join('')
}

/**
 * Whether a value should count as "no text".
 *
 * A draft that ends blank is removed rather than left as an invisible layer
 * the user cannot find or select.
 */
export function isBlankText(value: string): boolean {
  return value.trim().length === 0
}

/** Immutably patch the first span, leaving any others untouched. */
export function patchTextSpan(data: TextLayerData, patch: Partial<TextSpan>): TextLayerData {
  const first = data.spans[0]
  if (!first) return data
  return { ...data, spans: [{ ...first, ...patch }, ...data.spans.slice(1)] }
}

/**
 * The selected layer that a text session should edit, if any.
 *
 * Locked and hidden layers are excluded for the same reason hit-testing
 * excludes them: they are not currently the user's to manipulate.
 */
export function editableTextLayer(
  layers: readonly Layer[],
  selection: readonly string[],
): Layer | undefined {
  for (const id of selection) {
    const layer = layers.find((candidate) => candidate.id === id)
    if (layer && layer.type === 'text' && !layer.locked && !layer.hidden) return layer
  }
  return undefined
}

export interface TextSession {
  /**
   * `existing` edits a layer that was already in the document; `draft` creates
   * one. The distinction survives to Done, where a blank *draft* is removed but
   * a blank existing layer is not — emptying an existing layer is an edit the
   * user can undo, not a reason to delete their layer behind their back.
   */
  kind: 'draft' | 'existing'
  /** Set for `existing`; a draft has no id until it is created. */
  layerId?: string
  /** What the input opens with. */
  initialValue: string
}

/** Decide what opening the text tool means for this document and selection. */
export function resolveTextSession(
  layers: readonly Layer[],
  selection: readonly string[],
): TextSession {
  const existing = editableTextLayer(layers, selection)
  if (!existing) return { kind: 'draft', initialValue: '' }
  return {
    kind: 'existing',
    layerId: existing.id,
    initialValue: textValueOf(existing.data as TextLayerData),
  }
}

/**
 * A fresh, empty text layer for the given profile.
 *
 * Deliberately empty: seeding placeholder content persists a string the user
 * never typed, which then has to be cleared before they can type, and survives
 * into the document if they cancel badly. The placeholder belongs on the input.
 */
export function createTextDraft(profile: EditorProfile, id = createId('text')): Layer {
  void profile
  return {
    id,
    type: 'text',
    transform: { x: 0.5, y: DRAFT_Y, scale: 1, rotation: 0 },
    opacity: 1,
    blendMode: 'normal',
    data: {
      spans: [{ text: '', fontFamily: 'System', fontSize: DEFAULT_TEXT_SIZE, color: '#ffffff' }],
      align: 'center',
      maxWidth: DRAFT_MAX_WIDTH,
    } satisfies TextLayerData,
  }
}

/**
 * What a font picker should show for a registry entry.
 *
 * Falls back to the family name, which is what a plugin that supplies no label
 * effectively asked for.
 */
export function fontLabel(font: { family: string; label?: string }): string {
  const label = font.label?.trim()
  return label && label.length > 0 ? label : font.family
}

/** The family name that means "whatever the platform provides". */
export const SYSTEM_FONT_FAMILY = 'System'

/**
 * The font list a picker offers: the system face first, then registry fonts.
 *
 * The system face is always present and always works, so text is never left
 * without a usable font while a custom face loads or fails.
 */
export function fontChoices(
  fonts: readonly { family: string; label?: string }[],
): Array<{ family: string; label: string }> {
  const choices = [{ family: SYSTEM_FONT_FAMILY, label: 'System' }]
  for (const font of fonts) {
    if (font.family === SYSTEM_FONT_FAMILY) continue
    choices.push({ family: font.family, label: fontLabel(font) })
  }
  return choices
}
