import type { TextLayerData, TextSpan } from '@pictor-sdk/core'
import type { Micros, VideoOverlay } from '@pictor-sdk/video-core'
import {
  SYSTEM_FACE,
  faceById,
  faceIdentityMismatch,
  fontBlockedReason,
  type FontCatalog,
  type FontFace,
  type FontStatus,
} from './fontCatalog'
import {
  createTextOverlay,
  isBlankText,
  readTextData,
  withAlign,
  withDecoration,
  withMaxWidth,
  withSpanStyle,
  withText,
  type DecorationInput,
} from './textSession'

/**
 * One editing session for the text sheet: local until confirmed.
 *
 * ## Why a draft at all
 *
 * Because Cancel has to mean *nothing happened*, and the cheapest way to
 * guarantee that is for nothing to have happened. A sheet that dispatched as
 * the person typed would need Cancel to undo an unknown number of commands, and
 * "unknown number" is how a cancel ends up eating the edit before it.
 *
 * So every setter writes here, `commit` produces exactly **one** payload, and
 * `cancel` produces none. A whole session — new words, a new size, a new
 * colour, a new alignment — is one `overlay/patch` and therefore one undo.
 *
 * ## Fonts
 *
 * A draft may not be committed while its face is pending or missing, and it
 * says which by name. The alternative — saving with whatever can be drawn — is
 * the editor quietly changing a document because of a transient device
 * condition, and the person finding out at export.
 *
 * A face that becomes ready moves the catalog's revision, which this mirrors,
 * so the preview refreshes and measurement and rasterisation are invalidated
 * through the path that already exists for it.
 *
 * @experimental
 */

/** @experimental */
export type TextDraftCommit =
  | { kind: 'create'; overlay: VideoOverlay }
  | { kind: 'patch'; id: string; patch: Partial<Omit<VideoOverlay, 'id' | 'type'>> }

/** @experimental */
export interface TextDraftOptions {
  catalog: FontCatalog
  /** Editing an existing overlay. Omit to create a new one. */
  overlay?: VideoOverlay
  /** Where a newly created overlay begins. Ignored when editing. */
  start?: Micros
  durationUs?: Micros
  /** Called when the draft or the catalog changes. */
  onChange?: () => void
}

/** @experimental */
export interface TextDraft {
  text(): string
  face(): FontFace
  status(): FontStatus
  data(): TextLayerData
  /** The catalog revision this draft last saw. Changes invalidate the preview. */
  revision(): number
  /** Why it cannot be saved, for a person to read, or `null`. */
  blockedReason(): string | null
  canSave(): boolean

  setText(text: string): void
  setFace(faceId: string): void
  setSize(fontSize: number): void
  setColor(color: string): void
  setWeight(weight: number): void
  setAlign(align: TextLayerData['align']): void
  setMaxWidth(maxWidth: number): void
  setDecoration(input: DecorationInput): void

  /** One payload, or `null` if there is nothing valid to commit. */
  commit(): TextDraftCommit | null
  /** Abandon it. Nothing was dispatched, so nothing is undone. */
  cancel(): void
  /** Stop listening. A disposed draft ignores the catalog entirely. */
  dispose(): void
}

const DEFAULT_TEXT = ''

/** @experimental */
export function createTextDraft(options: TextDraftOptions): TextDraft {
  const { catalog, overlay, onChange } = options
  const existing = overlay ? readTextData(overlay) : null

  let snapshot = catalog.snapshot()
  let revision = snapshot.revision
  let disposed = false
  let cancelled = false

  let text = existing?.spans[0]?.text ?? DEFAULT_TEXT
  let faceId = existing?.spans[0]?.fontId ?? (existing ? undefined : SYSTEM_FACE.id)
  let declaredFamily = existing?.spans[0]?.fontFamily
  let span: Partial<Omit<TextSpan, 'text'>> = {
    fontSize: existing?.spans[0]?.fontSize,
    color: existing?.spans[0]?.color,
    fontWeight: existing?.spans[0]?.fontWeight,
  }
  let align: TextLayerData['align'] = existing?.align ?? 'center'
  let maxWidth = existing?.maxWidth ?? 0.8
  let decoration: DecorationInput = {}

  /*
    Unsubscribed on dispose, and inert afterwards.

    Two guards rather than one: a listener that is removed can still be called
    once if the catalog is mid-notification, and a stale notification updating a
    closed sheet is how a reopened sheet shows the previous edit.
  */
  const unsubscribe = catalog.subscribe(() => {
    if (disposed) return
    snapshot = catalog.snapshot()
    revision = snapshot.revision
    onChange?.()
  })

  const currentFace = (): FontFace => faceById(snapshot, faceId, declaredFamily)
  const currentStatus = (): FontStatus => snapshot.status(currentFace().id)

  const build = (): TextLayerData => {
    const face = currentFace()
    return {
      spans: [
        {
          text,
          fontFamily: face.family,
          fontId: face.id,
          fontSize: span.fontSize ?? 0.08,
          fontWeight: span.fontWeight ?? 700,
          color: span.color ?? '#ffffff',
        },
      ],
      align,
      maxWidth,
    }
  }

  const touched = () => {
    if (!disposed) onChange?.()
  }

  return {
    text: () => text,
    face: currentFace,
    status: currentStatus,
    data: build,
    revision: () => revision,

    blockedReason() {
      if (isBlankText(text)) return null
      const face = currentFace()
      const blocked = fontBlockedReason(face, currentStatus())
      if (blocked) return blocked
      /*
        A document whose stored family contradicts its face id. Reported rather
        than repaired: repairing means choosing which of the two the person
        meant, and the editor does not know.
      */
      return faceIdentityMismatch(snapshot, { fontId: face.id, fontFamily: declaredFamily })
    },

    canSave() {
      if (cancelled || disposed) return false
      if (isBlankText(text)) return false
      if (currentStatus() !== 'ready') return false
      const face = currentFace()
      return faceIdentityMismatch(snapshot, { fontId: face.id, fontFamily: declaredFamily }) === null
    },

    setText(next) { text = next; touched() },
    setFace(nextId) {
      faceId = nextId
      // The declared family follows the chosen face; it is only a fallback for
      // an id the catalog has never heard of.
      declaredFamily = faceById(snapshot, nextId, declaredFamily).family
      touched()
    },
    setSize(fontSize) { span = { ...span, fontSize }; touched() },
    setColor(color) { span = { ...span, color }; touched() },
    setWeight(fontWeight) { span = { ...span, fontWeight }; touched() },
    setAlign(next) { align = next; touched() },
    setMaxWidth(next) { maxWidth = Math.min(1, Math.max(0.05, next)); touched() },
    setDecoration(input) { decoration = { ...decoration, ...input }; touched() },

    commit() {
      if (cancelled || disposed) return null
      if (isBlankText(text)) return null
      if (currentStatus() !== 'ready') return null
      const face = currentFace()
      if (faceIdentityMismatch(snapshot, { fontId: face.id, fontFamily: declaredFamily })) return null
      if (overlay === undefined) {
        const created = createTextOverlay({
          start: options.start ?? 0,
          durationUs: options.durationUs,
          text,
          align,
          maxWidth,
          span: {
            fontFamily: face.family,
            fontId: face.id,
            fontSize: span.fontSize,
            fontWeight: span.fontWeight,
            color: span.color,
          },
        })
        const decorated = { ...created, ...withDecoration(created, decoration) }
        return { kind: 'create', overlay: decorated }
      }

      /*
        One patch for the whole session.

        Applied in sequence to a working copy so the last write wins for each
        field, then handed back as a single payload — the reducer sees one
        command and history gains one entry.
      */
      let working = overlay
      working = { ...working, ...withText(working, text) }
      working = {
        ...working,
        ...withSpanStyle(working, {
          fontFamily: face.family,
          fontId: face.id,
          fontSize: span.fontSize,
          fontWeight: span.fontWeight,
          color: span.color,
        }),
      }
      working = { ...working, ...withAlign(working, align) }
      working = { ...working, ...withMaxWidth(working, maxWidth) }
      working = { ...working, ...withDecoration(working, decoration) }
      return { kind: 'patch', id: overlay.id, patch: { data: working.data } }
    },

    cancel() {
      cancelled = true
      // Deliberately nothing else. No command was ever issued, so there is
      // nothing to reverse — which is the whole reason the draft is local.
      touched()
    },

    dispose() {
      disposed = true
      unsubscribe()
    },
  }
}
