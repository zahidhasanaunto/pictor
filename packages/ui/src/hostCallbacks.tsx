import { type InsertableImage } from '@pictor-sdk/core'
import React, { createContext, useContext, useRef } from 'react'

/**
 * Callbacks the host supplies to `<Editor>` that panels deep in the tree need.
 *
 * Held in a **ref** rather than state. A callback prop is usually an inline
 * arrow recreated every render, so storing it in state would notify on every
 * render and re-render forever; consumers read `.current` at call time instead
 * and never re-render because the host re-created its closure.
 *
 * @experimental
 */
export interface HostCallbacks {
  /**
   * Asked to supply photos when the user presses the add-photo control.
   *
   * The library never touches the gallery itself: permissions, the picker and
   * any HEIC/HEIF transcoding are the host's, which is what keeps the library
   * free of Expo and of native code. Resolve `null` or `[]` for cancellation.
   */
  requestImages?: () => Promise<readonly InsertableImage[] | null>
  /** Where a failed request is reported. */
  onError?: (error: unknown) => void
}

const Context = createContext<{ current: HostCallbacks } | null>(null)

/**
 * Makes the host's callbacks reachable from panels deep in the tree.
 *
 * Mounted by `<Editor>`; a host composing its own editor from slots mounts it
 * itself, or omits it and the controls render unavailable.
 *
 * @experimental
 */
export function HostCallbacksProvider({
  value,
  children,
}: {
  value: HostCallbacks
  children?: React.ReactNode
}) {
  const ref = useRef<HostCallbacks>(value)
  // Updated during render on purpose: a panel that calls one of these in the
  // same commit must see the latest, and an effect would be a frame late.
  ref.current = value
  return <Context.Provider value={ref}>{children}</Context.Provider>
}

/**
 * The host's callbacks, as a stable ref.
 *
 * Returns an empty set outside an `<Editor>` rather than throwing — a panel
 * rendered standalone should degrade to "unavailable", not crash.
 *
 * @experimental
 */
export function useHostCallbacks(): { current: HostCallbacks } {
  const fallback = useRef<HostCallbacks>({})
  return useContext(Context) ?? fallback
}
