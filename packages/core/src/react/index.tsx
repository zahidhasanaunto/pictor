import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from 'react'
import { createDocument, createDocumentFromSource } from '../document'
import { createEditorStore, type EditorState, type EditorStore } from '../store'
import {
  type EditorApi,
  type EditorDocument,
  type EditorPlugin,
  type EditorProfile,
  type LayerBase,
  type LutDefinition,
  type Size,
  type ToolDefinition,
} from '../types'

const EditorContext = createContext<EditorStore | null>(null)

export interface EditorProviderProps {
  profile: EditorProfile
  plugins?: EditorPlugin[]
  /** Full document takes precedence over `source`. */
  initialDocument?: EditorDocument
  /** Convenience: single image layer sized to the profile canvas. */
  source?: unknown
  /** Natural pixel size of `source`, if known up front. */
  intrinsic?: Size
  children?: ReactNode
}

/**
 * Owns the editor store for the subtree. All headless hooks read from here.
 * The store is created once; profile/plugins changes require a remount (key).
 */
export function EditorProvider(props: EditorProviderProps) {
  const storeRef = useRef<EditorStore | null>(null)
  if (storeRef.current === null) {
    const initialDocument =
      props.initialDocument ??
      (props.source !== undefined && props.source !== null
        ? createDocumentFromSource(props.profile, props.source, props.intrinsic)
        : createDocument({ size: props.profile.canvas }))
    storeRef.current = createEditorStore({
      profile: props.profile,
      plugins: props.plugins,
      initialDocument,
    })
  }
  return createElement(EditorContext.Provider, { value: storeRef.current }, props.children)
}

/** Escape hatch for renderer/UI packages; not part of the stable public API. */
export function useEditorStore(): EditorStore {
  const store = useContext(EditorContext)
  if (!store) throw new Error('useEditorStore must be used inside <EditorProvider>')
  return store
}

function useEditorState(): EditorState {
  const store = useEditorStore()
  return useSyncExternalStore(store.subscribe, store.getState, store.getState)
}

/**
 * The headless API. If a consumer can build a complete alternative UI using
 * only these hooks, the library is genuinely customisable.
 */
export function useEditor(): EditorApi {
  const store = useEditorStore()
  const state = useEditorState()
  const exportFn = useCallback<EditorApi['export']>((spec) => store.export(spec), [store])
  return useMemo(
    () => ({
      document: state.document,
      profile: store.profile,
      selection: state.selection,
      activeTool: state.activeTool,
      canUndo: state.canUndo,
      canRedo: state.canRedo,
      dispatch: store.dispatch,
      select: store.select,
      setActiveTool: store.setActiveTool,
      export: exportFn,
    }),
    [state, store, exportFn],
  )
}

export function useLayer<T = unknown>(id: string): LayerBase<string, T> | undefined {
  const state = useEditorState()
  return state.document.layers.find((l) => l.id === id) as LayerBase<string, T> | undefined
}

export function useTools(): ToolDefinition[] {
  return useEditorStore().registry.tools
}

export function useLuts(): LutDefinition[] {
  return useEditorStore().registry.luts
}
