import { type PreviewLayerTransform } from '@pictor/skia'
import React, { createContext, useCallback, useContext, useMemo, useState } from 'react'

export interface InteractionState {
  previews: readonly PreviewLayerTransform[]
  setPreview(preview: PreviewLayerTransform | null): void
  cropActive: boolean
  setCropActive(active: boolean): void
}

const Context = createContext<InteractionState | null>(null)

export function InteractionProvider({ children }: { children?: React.ReactNode }) {
  const [preview, setPreviewValue] = useState<PreviewLayerTransform | null>(null)
  const [cropActive, setCropActive] = useState(false)
  const setPreview = useCallback((value: PreviewLayerTransform | null) => setPreviewValue(value), [])
  const value = useMemo(
    () => ({ previews: preview ? [preview] : [], setPreview, cropActive, setCropActive }),
    [preview, setPreview, cropActive],
  )
  return <Context.Provider value={value}>{children}</Context.Provider>
}

export function useInteractionState(): InteractionState {
  const value = useContext(Context)
  if (!value) throw new Error('interaction components must be used inside <Editor>')
  return value
}
