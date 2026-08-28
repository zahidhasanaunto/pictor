import React, { createContext, useCallback, useContext, useRef, useSyncExternalStore } from 'react'

/**
 * A tiny shared key/value store for panel ↔ canvas coordination (brush
 * config, sticker catalogs, eyedropper mode). Ephemeral — never touches the
 * document or history.
 */
export interface UiStateStore {
  get<T>(key: string, fallback: T): T
  set(key: string, value: unknown): void
  subscribe(listener: () => void): () => void
}

/** A scratch store for UI state that is neither document nor history. */
export function createUiStateStore(): UiStateStore {
  const values = new Map<string, unknown>()
  const listeners = new Set<() => void>()
  return {
    get: <T,>(key: string, fallback: T) =>
      (values.has(key) ? (values.get(key) as T) : fallback),
    set(key, value) {
      values.set(key, value)
      for (const l of [...listeners]) l()
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}

const UiStateContext = createContext<UiStateStore | null>(null)

/**
 * Holds ephemeral panel state — which tab is open, which swatch is selected.
 *
 * Deliberately outside the document: none of it should be serialized, undoable,
 * or survive the editor closing.
 */
export function UiStateProvider({ children }: { children?: React.ReactNode }) {
  const ref = useRef<UiStateStore | null>(null)
  if (!ref.current) ref.current = createUiStateStore()
  return <UiStateContext.Provider value={ref.current}>{children}</UiStateContext.Provider>
}

/** Read and write one key of the ephemeral UI state. Throws outside an `<Editor>`. */
export function useUiState<T>(key: string, fallback: T): [T, (value: T) => void] {
  const store = useContext(UiStateContext)
  if (!store) throw new Error('useUiState must be used inside <Editor> (UiStateProvider)')
  const value = useSyncExternalStore(
    store.subscribe,
    () => store.get(key, fallback),
    () => store.get(key, fallback),
  )
  const set = useCallback((v: T) => store.set(key, v), [store, key])
  return [value, set]
}
