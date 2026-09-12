/**
 * `@pictor-sdk/video-text` — text as a Pictor video overlay.
 *
 * An **opt-in** renderer: a host builds it and supplies it to
 * `composeVideoFrame`'s overlay registry. `@pictor-sdk/video-skia` has no knowledge
 * of it, no dependency on it, and no text code of its own.
 *
 * The layout is the image editor's — `layoutTextParagraph` from
 * `@pictor-sdk/skia` — so there is one text-layout formula with two adapters over
 * it rather than two formulas that agree until they do not.
 *
 * @experimental Every export here may change before 1.0.
 */
export { validateTextOverlayData } from './textData'

export {
  createTextOverlayRenderer,
  type TextOverlayRenderer,
  type TextOverlayRendererOptions,
} from './textOverlay'

export { textVisualBounds, type TextBleed } from './exportRaster'

export {
  DEFAULT_TEXT_DURATION_US,
  DEFAULT_TEXT_SPAN,
  createTextOverlay,
  placeOverlay,
  duplicateTextOverlay,
  isBlankText,
  readTextData,
  retimeOverlay,
  withAlign,
  withDecoration,
  withMaxWidth,
  withSpanStyle,
  withText,
  type CreateTextOverlayInput,
  type DecorationInput,
  type OverlayPlacement,
} from './textSession'

export {
  SYSTEM_FACE,
  faceById,
  faceIdentityMismatch,
  fontBlockedReason,
  type FontCatalog,
  type FontCatalogSnapshot,
  type FontFace,
  type FontStatus,
} from './fontCatalog'

export {
  createTextDraft,
  type TextDraft,
  type TextDraftCommit,
  type TextDraftOptions,
} from './textDraft'

export {
  createFontCatalog,
  type FontCatalogAdapter,
  type FontStoreLike,
} from './fontCatalogAdapter'
