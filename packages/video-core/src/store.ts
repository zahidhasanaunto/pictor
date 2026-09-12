import { createVideoHistory, type VideoHistory } from './history'
import { createVideoId } from './id'
import { createVideoProject } from './project'
import { clampMicros, type Micros } from './time'
import { clipAt, projectDuration, splitPoint } from './timeline'
import { type VideoCommand, type VideoProject } from './types'

/**
 * The timeline editor's state container: read, subscribe, dispatch.
 *
 * Framework-agnostic, like `@pictor-sdk/core`'s editor store and for the same
 * reason — the model has to be usable, and testable, without React. The React
 * bindings are a thin `useSyncExternalStore` layer over this.
 *
 * @experimental
 */

/**
 * Everything the editor holds: the project, plus the ephemeral state around it.
 *
 * Only `project` is serialized or undoable. The playhead and the selection are
 * deliberately outside history: undoing a trim should not also throw the
 * playhead back to wherever it happened to be when the trim started, and
 * undoing a colour change should not deselect the clip you are working on.
 *
 * @experimental
 */
export interface VideoEditorState {
  project: VideoProject
  /** Timeline time, in microseconds. Never past the project's end. */
  playheadUs: Micros
  /** Selected clip ids. Pruned when a clip is removed. */
  selection: string[]
  canUndo: boolean
  canRedo: boolean
}

/** @experimental */
export interface VideoStore {
  getState(): VideoEditorState
  subscribe(listener: () => void): () => void
  /** Apply any command from the closed union, including `history/*`. */
  dispatch(command: VideoCommand): void
  /** Move the playhead. Clamped to `[0, duration]`. */
  seek(timeUs: Micros): void
  select(ids: string[]): void

  /**
   * Run `body` as one undo entry.
   *
   * A trim drag dispatches a command per frame of the gesture; without this,
   * undo would walk back through every intermediate position. A throw cancels
   * the batch rather than ending it, so an interrupted gesture leaves the
   * project exactly as it was — the batch is compared by reference, so a
   * cancelled one pushes nothing.
   *
   * Nests: an inner `transact` does not close the outer one.
   */
  transact(body: () => void): void

  /**
   * Copy a clip in place, directly after the original.
   *
   * Composed from the closed command set rather than added to it: duplication
   * is `clip/add` with a cloned clip and an explicit index. Plugins and hosts
   * get the same guarantee — the reducer's branches are fixed.
   */
  duplicate(clipId: string): void

  /**
   * Split whatever sits under the playhead. Returns whether it happened.
   *
   * Refuses at a boundary instead of nudging: a 1 ms sliver nobody asked for is
   * worse than doing nothing, and the caller needs to know which occurred.
   */
  splitAtPlayhead(): boolean
}

/** @experimental */
export function createVideoStore(initial: VideoProject = createVideoProject()): VideoStore {
  const history: VideoHistory = createVideoHistory(initial)
  const listeners = new Set<() => void>()

  let state: VideoEditorState = {
    project: history.present,
    playheadUs: 0,
    selection: [],
    canUndo: history.canUndo,
    canRedo: history.canRedo,
  }

  function emit() {
    for (const listener of [...listeners]) listener()
  }

  /**
   * Rebuild the snapshot from history plus the ephemeral fields.
   *
   * Both ephemeral fields are reconciled against the project here rather than
   * at each call site. An edit can delete the clip you had selected or shorten
   * the timeline out from under the playhead, and neither should be left
   * pointing at something that no longer exists.
   */
  function refresh(partial?: Partial<Pick<VideoEditorState, 'playheadUs' | 'selection'>>) {
    const project = history.present
    const duration = projectDuration(project)
    const selection = (partial?.selection ?? state.selection).filter((id) =>
      project.clips.some((clip) => clip.id === id),
    )
    state = {
      project,
      playheadUs: clampMicros(partial?.playheadUs ?? state.playheadUs, 0, duration),
      selection,
      canUndo: history.canUndo,
      canRedo: history.canRedo,
    }
    emit()
  }

  function changed(before: VideoEditorState): boolean {
    return (
      before.project !== state.project ||
      before.playheadUs !== state.playheadUs ||
      before.selection !== state.selection ||
      // Undo availability is part of the snapshot, not a derived extra. Closing
      // a batch moves it without moving the project, and a comparison that
      // ignored it reverted the refreshed state and left the flag stale.
      before.canUndo !== state.canUndo ||
      before.canRedo !== state.canRedo
    )
  }

  let batchDepth = 0

  const store: VideoStore = {
    getState: () => state,

    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },

    dispatch(command) {
      const before = state
      // `apply` reports whether the project moved; the ephemeral fields can
      // still need reconciling when it did, so refresh runs either way and the
      // emit is decided by comparing snapshots.
      const applied = history.apply(command)
      // Closing a batch changes what undo can do without changing the present
      // project: `endBatch` pushes the pre-batch project onto the past and
      // reports that it applied nothing. Returning early on that shape left
      // `canUndo` as it was before the gesture — the edit was in the history and
      // the store said there was nothing to undo, so Undo stayed greyed out
      // after every trim, speed change and reorder. `transact` was unaffected
      // because it calls `history.apply` and `refresh` directly, which is how
      // this survived a suite that tests batching.
      const availabilityMoved =
        before.canUndo !== history.canUndo || before.canRedo !== history.canRedo
      if (!applied && before.project === history.present && !availabilityMoved) return
      refresh()
      if (!changed(before)) state = before
    },

    seek(timeUs) {
      if (state.playheadUs === clampMicros(timeUs, 0, projectDuration(state.project))) return
      refresh({ playheadUs: timeUs })
    },

    select(ids) {
      refresh({ selection: ids })
    },

    transact(body) {
      batchDepth += 1
      if (batchDepth === 1) history.apply({ type: 'history/beginBatch' })
      try {
        body()
      } catch (error) {
        batchDepth -= 1
        if (batchDepth === 0) {
          history.apply({ type: 'history/cancelBatch' })
          refresh()
        }
        throw error
      }
      batchDepth -= 1
      if (batchDepth === 0) {
        history.apply({ type: 'history/endBatch' })
        refresh()
      }
    },

    duplicate(clipId) {
      const index = state.project.clips.findIndex((clip) => clip.id === clipId)
      if (index < 0) return
      const original = state.project.clips[index]!
      store.dispatch({
        type: 'clip/add',
        clip: { ...original, id: createVideoId('clip') },
        at: index + 1,
      })
    },

    splitAtPlayhead() {
      const under = clipAt(state.project, state.playheadUs)
      if (!under) return false
      const id = under.placement.clip.id
      if (!splitPoint(state.project, id, state.playheadUs)) return false
      const before = state.project
      store.dispatch({ type: 'clip/split', id, at: state.playheadUs })
      return state.project !== before
    },
  }

  return store
}
