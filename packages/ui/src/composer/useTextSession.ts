import {
  clampTextSize,
  collapseTextSpans,
  createTextDraft,
  needsSpanCollapse,
  isBlankText,
  patchTextSpan,
  resolveTextSession,
  textSpanOf,
  textValueOf,
  useEditor,
  type Layer,
  type TextLayerData,
  type TextSpan,
} from '@pictor-sdk/core'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

/**
 * The state and commands behind a text-editing session.
 *
 * This is the whole contract a composer needs, so the default composer and any
 * replacement are built on exactly the same surface — which is what makes the
 * default one genuinely replaceable rather than merely swappable-in-principle.
 *
 * The session owns its history batch. The text tool has no bottom-sheet panel —
 * the composer *is* its UI — so `ToolPanelHost` never opens one for it, and the
 * session must, or every keystroke would be its own undo entry. Opening it here
 * also fixes the ordering: the batch is open before the draft is created,
 * which it would not be if a parent opened it in its own mount effect (effects
 * run child-first).
 *
 * @experimental
 */
export interface TextSessionController {
  /** The layer being edited — a fresh draft, or the one that was selected. */
  layer: Layer | undefined
  /** Whether this session created the layer, which decides blank-Done. */
  kind: 'draft' | 'existing'
  /** Current text. Mirrors the document; drives the input's value. */
  value: string
  /** Replace the text. */
  setValue(next: string): void
  /** The span the composer styles as a whole. */
  span: TextSpan | undefined
  /** Full layer data, for alignment/fill/stroke/shadow controls. */
  data: TextLayerData | undefined
  /** Patch the styled span — font, size, colour, weight, spacing. */
  styleSpan(patch: Partial<TextSpan>): void
  /** Patch layer-level text data — alignment, fill, stroke, shadow, maxWidth. */
  styleText(patch: Partial<TextLayerData>): void
  /** Set a normalized font size, held inside the supported range. */
  setSize(size: number): void
  /**
   * Finish. A draft that ended blank is discarded and records nothing.
   *
   * Returns the committed layer id, or `null` when nothing was kept.
   */
  commit(): string | null
  /** Abandon. Restores the document to exactly its state when the tool opened. */
  cancel(): void
}

/** Hooks into the composing session — chiefly what to do when it ends. */
export interface UseTextSessionOptions {
  /**
   * Edit this layer instead of resolving from the selection. Lets a custom UI
   * request editing for a specific layer — the re-entry API.
   */
  layerId?: string
  /** Called once the session has committed or been discarded. */
  onFinished?: (layerId: string | null) => void
}

/**
 * Open a text-editing session for the current selection (or `layerId`).
 *
 * Creates its draft on mount so the canvas shows the layer immediately and the
 * caret has something to sit on.
 */
export function useTextSession(options: UseTextSessionOptions = {}): TextSessionController {
  const { document, dispatch, profile, selection, select } = useEditor()
  const { layerId: requestedId, onFinished } = options

  // Resolved once: what the session is editing must not change under the user
  // because the selection moved.
  const [session] = useState(() =>
    resolveTextSession(document.layers, requestedId ? [requestedId] : selection),
  )
  const [draftId, setDraftId] = useState<string | null>(null)
  const finished = useRef(false)
  /**
   * The selection as it was before the session opened.
   *
   * Rolling the *document* back is not enough: a draft replaces the selection
   * with its own id, so a rollback that clears the selection leaves the editor
   * in a state the user never chose. Captured once, restored on every rollback
   * path — Cancel, blank-draft Done, and unmount.
   */
  const priorSelection = useRef<string[]>([])
  const capturedPrior = useRef(false)
  if (!capturedPrior.current) {
    capturedPrior.current = true
    priorSelection.current = [...selection]
  }

  const latest = useRef({ document, dispatch, select, selection, profile })
  latest.current = { document, dispatch, select, selection, profile }

  // Open the transaction, then create the draft inside it. Both exactly once:
  // a second draft would be a second layer, and a second batch would leak depth.
  useEffect(() => {
    latest.current.dispatch({ type: 'history/beginBatch', label: 'text' })
    if (session.kind === 'draft') {
      const draft = createTextDraft(latest.current.profile)
      setDraftId(draft.id)
      latest.current.dispatch({ type: 'layer/add', layer: draft })
      latest.current.select([draft.id])
    } else if (session.layerId) {
      // Whole-layer editing cannot address more than one span, so a multi-span
      // layer is collapsed up front — inside the batch, so Cancel reverses it
      // exactly. See `collapseTextSpans` for why.
      const layer = latest.current.document.layers.find((l) => l.id === session.layerId)
      const layerData = layer?.data as TextLayerData | undefined
      if (layerData && needsSpanCollapse(layerData)) {
        latest.current.dispatch({
          type: 'layer/patchData',
          id: session.layerId,
          patch: { spans: collapseTextSpans(layerData).spans },
        })
      }
    }
    return () => {
      // Unmounting without Done or Cancel — a tool switch, a navigation, an
      // unmount mid-typing — must not leave the batch open or the edit applied.
      if (finished.current) return
      finished.current = true
      latest.current.dispatch({ type: 'history/cancelBatch' })
      latest.current.select(priorSelection.current)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const layerId = session.kind === 'existing' ? session.layerId! : draftId
  const layer = layerId ? document.layers.find((l) => l.id === layerId) : undefined
  const data = layer ? (layer.data as TextLayerData) : undefined
  const span = data ? textSpanOf(data) : undefined
  const value = data ? textValueOf(data) : ''

  // Read through refs so the commands keep a stable identity: a composer that
  // re-created its callbacks each keystroke would remount its controls.
  const idRef = useRef<string | null>(null)
  idRef.current = layerId ?? null
  const dataRef = useRef<TextLayerData | undefined>(undefined)
  dataRef.current = data

  const patchData = useCallback((patch: Partial<TextLayerData>) => {
    const id = idRef.current
    if (!id) return
    latest.current.dispatch({ type: 'layer/patchData', id, patch: patch as Record<string, unknown> })
  }, [])

  const setValue = useCallback(
    (next: string) => {
      const current = dataRef.current
      if (!current) return
      patchData({ spans: patchTextSpan(current, { text: next }).spans })
    },
    [patchData],
  )

  const styleSpan = useCallback(
    (patch: Partial<TextSpan>) => {
      const current = dataRef.current
      if (!current) return
      patchData({ spans: patchTextSpan(current, patch).spans })
    },
    [patchData],
  )

  const setSize = useCallback(
    (size: number) => styleSpan({ fontSize: clampTextSize(size) }),
    [styleSpan],
  )

  const commit = useCallback((): string | null => {
    if (finished.current) return null
    finished.current = true
    const id = idRef.current
    const blank = isBlankText(dataRef.current ? textValueOf(dataRef.current) : '')
    // A blank draft is discarded by cancelling, not by removing and committing:
    // `endBatch` compares opening and closing documents by identity, so
    // add-then-remove still pushes an undo entry that appears to do nothing.
    if (session.kind === 'draft' && blank) {
      latest.current.dispatch({ type: 'history/cancelBatch' })
      latest.current.select(priorSelection.current)
      onFinished?.(null)
      return null
    }
    latest.current.dispatch({ type: 'history/endBatch' })
    onFinished?.(id ?? null)
    return id ?? null
  }, [session.kind, onFinished])

  const cancel = useCallback(() => {
    if (finished.current) return
    finished.current = true
    latest.current.dispatch({ type: 'history/cancelBatch' })
    // Restore the whole editor state, not just the document: the session may
    // have moved the selection to its draft.
    latest.current.select(priorSelection.current)
    onFinished?.(null)
  }, [onFinished])

  return useMemo(
    () => ({
      layer,
      kind: session.kind,
      value,
      setValue,
      span,
      data,
      styleSpan,
      styleText: patchData,
      setSize,
      commit,
      cancel,
    }),
    [layer, session.kind, value, setValue, span, data, styleSpan, patchData, setSize, commit, cancel],
  )
}
