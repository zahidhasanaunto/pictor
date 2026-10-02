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
import { createVideoProject } from '../project'
import { createVideoStore, type VideoEditorState, type VideoStore } from '../store'
import { activeAt, clipAt, layout, projectDuration } from '../timeline'
import { type Micros } from '../time'
import { type VideoProject } from '../types'

/**
 * React bindings for the timeline editor.
 *
 * A thin `useSyncExternalStore` layer over {@link createVideoStore}, deliberately
 * — everything here is a selector or a callback, and the model underneath stays
 * usable and testable without React. `react` is an **optional** peer, matching
 * `@pictor-sdk/core`: importing this package does not require it.
 *
 * The hooks select narrowly. A timeline strip re-rendering because the playhead
 * moved is the difference between a scrub that tracks the finger and one that
 * does not, so `useVideoPlayhead` and `useVideoClips` are separate subscriptions
 * rather than one `useVideoState`.
 *
 * @experimental
 */

const VideoContext = createContext<VideoStore | null>(null)

/** @experimental */
export interface VideoProviderProps {
  /** The project to start from. Created empty when omitted. */
  initialProject?: VideoProject
  children?: ReactNode
}

/**
 * Owns the store for the subtree. Every hook below reads from here.
 *
 * The store is created once; changing `initialProject` afterwards does nothing,
 * because loading a different project mid-session is a remount (`key`) rather
 * than a prop change that would silently discard the user's history.
 *
 * @experimental
 */
export function VideoProvider(props: VideoProviderProps) {
  const storeRef = useRef<VideoStore | null>(null)
  if (storeRef.current === null) {
    storeRef.current = createVideoStore(props.initialProject ?? createVideoProject())
  }
  return createElement(VideoContext.Provider, { value: storeRef.current }, props.children)
}

/** The store itself. For UI packages and escape hatches. @experimental */
export function useVideoStore(): VideoStore {
  const store = useContext(VideoContext)
  if (!store) {
    throw new Error('useVideoStore must be used inside a <VideoProvider>')
  }
  return store
}

/**
 * Subscribe to a slice of editor state.
 *
 * `selector` must return a stable value for unchanged state — a fresh object or
 * array every call makes `useSyncExternalStore` re-render forever, and the
 * failure looks like a performance problem rather than the bug it is. The
 * selectors below all return either the identical reference the store holds or
 * a primitive, and callers should do the same.
 *
 * @experimental
 */
export function useVideoSelector<T>(selector: (state: VideoEditorState) => T): T {
  const store = useVideoStore()
  return useSyncExternalStore(
    store.subscribe,
    () => selector(store.getState()),
    () => selector(store.getState()),
  )
}

/** The whole project. Re-renders on any edit. @experimental */
export function useVideoProject(): VideoProject {
  return useVideoSelector((state) => state.project)
}

/** The clips, in order. @experimental */
export function useVideoClips() {
  return useVideoSelector((state) => state.project.clips)
}

/** The playhead, in microseconds, and a setter. @experimental */
export function useVideoPlayhead(): [Micros, (timeUs: Micros) => void] {
  const store = useVideoStore()
  const playheadUs = useVideoSelector((state) => state.playheadUs)
  const seek = useCallback((timeUs: Micros) => store.seek(timeUs), [store])
  return [playheadUs, seek]
}

/** Selected clip ids, and a setter. @experimental */
export function useVideoSelection(): [string[], (ids: string[]) => void] {
  const store = useVideoStore()
  const selection = useVideoSelector((state) => state.selection)
  const select = useCallback((ids: string[]) => store.select(ids), [store])
  return [selection, select]
}

/**
 * Where every clip sits on the timeline, and how long the whole thing is.
 *
 * Memoised on the project reference so a scrub — which changes the playhead and
 * nothing else — does not recompute the layout on every frame of the gesture.
 *
 * @experimental
 */
export function useVideoLayout() {
  const project = useVideoProject()
  return useMemo(
    () => ({ placements: layout(project), durationUs: projectDuration(project) }),
    [project],
  )
}

/**
 * What is under the playhead right now: the clip, and everything active.
 *
 * This is what a preview renders and what a player seeks with, so it recomputes
 * when either the project or the playhead moves — which is the point of it.
 *
 * @experimental
 */
export function useVideoFrameAtPlayhead() {
  const project = useVideoProject()
  const [playheadUs] = useVideoPlayhead()
  return useMemo(
    () => ({
      playheadUs,
      clip: clipAt(project, playheadUs),
      active: activeAt(project, playheadUs),
    }),
    [project, playheadUs],
  )
}

/**
 * The editing operations, as stable callbacks.
 *
 * Every one of them goes through the closed command set or through a store
 * method composed from it; none of them reaches into the project directly.
 * That is the invariant a host UI has to be able to rely on — replacing this
 * package's UI must not mean losing undo.
 *
 * @experimental
 */
export function useVideoEditor() {
  const store = useVideoStore()
  const canUndo = useVideoSelector((state) => state.canUndo)
  const canRedo = useVideoSelector((state) => state.canRedo)

  return useMemo(
    () => ({
      canUndo,
      canRedo,
      /**
       * Hand the editor the document it starts from.
       *
       * Not an edit, so there is nothing to undo back to: a host filling a new
       * editor with the clips a person just picked is establishing what they
       * are editing, not changing it. Use it once, at intake; everything after
       * is an ordinary command and stays undoable.
       */
      establish: (project: VideoProject) =>
        store.dispatch({ type: 'history/establish', project }),
      undo: () => store.dispatch({ type: 'history/undo' }),
      redo: () => store.dispatch({ type: 'history/redo' }),
      remove: (id: string) => store.dispatch({ type: 'clip/remove', id }),
      reorder: (id: string, to: number) => store.dispatch({ type: 'clip/reorder', id, to }),
      duplicate: (id: string) => store.duplicate(id),
      splitAtPlayhead: () => store.splitAtPlayhead(),
      trim: (id: string, bounds: { sourceIn?: Micros; sourceOut?: Micros }) =>
        store.dispatch({ type: 'clip/trim', id, ...bounds }),
      /** One undo entry for a whole gesture. See `VideoStore.transact`. */
      transact: (body: () => void) => store.transact(body),
      dispatch: store.dispatch,
    }),
    [store, canUndo, canRedo],
  )
}
