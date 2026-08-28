import { createHistory, type History } from './history'
import { createRegistry, type EditorRegistry } from './registry'
import {
  type Command,
  type EditorDocument,
  type EditorPlugin,
  type EditorProfile,
  type ExportSpec,
} from './types'

/**
 * Everything the editor holds: the document, plus the ephemeral state around it.
 *
 * Only `document` is serialized or undoable. Selection and the active tool are
 * deliberately outside history, so undo never surprises you by re-selecting.
 */
export interface EditorState {
  document: EditorDocument
  /** Ephemeral UI state — never serialized, never in history. */
  selection: string[]
  activeTool: string | null
  canUndo: boolean
  canRedo: boolean
}

/**
 * Renders a document to encoded bytes.
 *
 * Supplied by the renderer rather than implemented here — core cannot draw —
 * which is what lets `editor.export()` work headlessly once a canvas has
 * registered one.
 */
export type Exporter = (doc: EditorDocument, spec: ExportSpec) => Promise<Uint8Array>

/**
 * The editor's state container: read, subscribe, dispatch.
 *
 * Framework-agnostic on purpose. The React bindings are a thin layer over this,
 * so the document model is usable without React at all.
 */
export interface EditorStore {
  getState(): EditorState
  subscribe(listener: () => void): () => void
  dispatch(cmd: Command): void
  select(ids: string[]): void
  setActiveTool(id: string | null): void
  registry: EditorRegistry
  profile: EditorProfile
  /**
   * The renderer (e.g. <EditorCanvas/>) registers itself here so the
   * headless `export()` API works without core importing any renderer.
   */
  setExporter(exporter: Exporter | null): void
  export(spec?: Partial<ExportSpec>): Promise<Uint8Array>
}

/** What a store needs at creation: the profile, its plugins, and a document. */
export interface CreateEditorStoreOptions {
  profile: EditorProfile
  plugins?: EditorPlugin[]
  initialDocument: EditorDocument
}

/**
 * Small vanilla store — no redux, no zustand. React bindings sit on top via
 * useSyncExternalStore; the store itself is usable from plain JS/tests.
 */
export function createEditorStore(options: CreateEditorStoreOptions): EditorStore {
  const registry = createRegistry(options.profile, options.plugins)
  const history: History = createHistory(options.initialDocument)
  const listeners = new Set<() => void>()
  let exporter: Exporter | null = null

  let state: EditorState = {
    document: history.present,
    selection: [],
    activeTool: null,
    canUndo: history.canUndo,
    canRedo: history.canRedo,
  }

  function emit() {
    for (const listener of [...listeners]) listener()
  }

  function refresh(partial?: Partial<Pick<EditorState, 'selection' | 'activeTool'>>) {
    const doc = history.present
    // prune selection of layers that no longer exist
    const selection = (partial?.selection ?? state.selection).filter((id) =>
      doc.layers.some((l) => l.id === id),
    )
    state = {
      document: doc,
      selection,
      activeTool: partial?.activeTool !== undefined ? partial.activeTool : state.activeTool,
      canUndo: history.canUndo,
      canRedo: history.canRedo,
    }
    emit()
  }

  return {
    registry,
    profile: options.profile,
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    dispatch(cmd) {
      const before = history.present
      history.apply(cmd)
      if (
        history.present !== before ||
        history.canUndo !== state.canUndo ||
        history.canRedo !== state.canRedo
      ) {
        refresh()
      }
    },
    select(ids) {
      refresh({ selection: ids })
    },
    setActiveTool(id) {
      if (id === state.activeTool) return
      refresh({ activeTool: id })
    },
    setExporter(fn) {
      exporter = fn
    },
    export(spec) {
      if (!exporter) {
        return Promise.reject(
          new Error(
            'no exporter registered — mount an <EditorCanvas/> (or call store.setExporter)',
          ),
        )
      }
      return exporter(state.document, { ...options.profile.export, ...spec })
    },
  }
}
