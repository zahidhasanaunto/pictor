import { NO_SNAP, type LayerSnapState } from '@pictor-sdk/core'
import { type PreviewLayerTransform } from '@pictor-sdk/skia'
import React, { createContext, useCallback, useContext, useMemo, useState } from 'react'

/**
 * Transient interaction state shared between the gesture surfaces and the
 * chrome. None of it is part of the document: it never reaches history,
 * serialization or export.
 *
 * Per-frame transforms stay on the UI thread as shared values (`previews`).
 * Only the discrete flags below cross to the JS thread, and only when they
 * actually change — a drag starting, a guide engaging, the delete target being
 * entered — so the render path is untouched while fingers move.
 */
export interface InteractionState {
  previews: readonly PreviewLayerTransform[]
  setPreview(preview: PreviewLayerTransform | null): void
  cropActive: boolean
  setCropActive(active: boolean): void
  /** True while a layer is being dragged/scaled/rotated. */
  layerDragActive: boolean
  setLayerDragActive(active: boolean): void
  /** True while the dragged layer is over the delete target. */
  overDeleteTarget: boolean
  setOverDeleteTarget(over: boolean): void
  /** Which alignment guides are currently engaged. */
  snap: LayerSnapState
  setSnap(snap: LayerSnapState): void
}

const Context = createContext<InteractionState | null>(null)

/**
 * Shares the in-flight interaction between the gesture surfaces and the canvas.
 *
 * How a live preview transform reaches the renderer without going through the
 * document — which would mean dispatching every frame.
 */
export function InteractionProvider({ children }: { children?: React.ReactNode }) {
  const [preview, setPreviewValue] = useState<PreviewLayerTransform | null>(null)
  const [cropActive, setCropActive] = useState(false)
  const [layerDragActive, setLayerDragActive] = useState(false)
  const [overDeleteTarget, setOverDeleteTarget] = useState(false)
  const [snap, setSnapValue] = useState<LayerSnapState>(NO_SNAP)

  const setPreview = useCallback((value: PreviewLayerTransform | null) => setPreviewValue(value), [])
  // identity-stable so worklets can call it through runOnJS without re-creating
  const setSnap = useCallback((value: LayerSnapState) => {
    setSnapValue((current) =>
      current.centerX === value.centerX &&
      current.centerY === value.centerY &&
      current.rotation === value.rotation
        ? current
        : value,
    )
  }, [])

  const value = useMemo(
    () => ({
      previews: preview ? [preview] : [],
      setPreview,
      cropActive,
      setCropActive,
      layerDragActive,
      setLayerDragActive,
      overDeleteTarget,
      setOverDeleteTarget,
      snap,
      setSnap,
    }),
    [preview, setPreview, cropActive, layerDragActive, overDeleteTarget, snap, setSnap],
  )
  return <Context.Provider value={value}>{children}</Context.Provider>
}

/** The current interaction. Throws outside an `<Editor>`, where there is none. */
export function useInteractionState(): InteractionState {
  const value = useContext(Context)
  if (!value) throw new Error('interaction components must be used inside <Editor>')
  return value
}
