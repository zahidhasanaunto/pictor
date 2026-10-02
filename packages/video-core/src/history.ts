import { equalValue } from './json'
import { reduceVideo } from './reducer'
import { type VideoCommand, type VideoProject } from './types'

/** Cap the past stack so a long editing session cannot grow memory unbounded. */
export const VIDEO_HISTORY_CAP = 100

/**
 * Undo/redo over whole projects.
 *
 * Entries are projects, not diffs: structural sharing makes them cheap, and it
 * means undo cannot drift from the state it claims to restore. Batches nest, so
 * a drag on a trim handle is one entry however many commands it dispatched.
 *
 * Deliberately the same semantics as the image editor's history, including the
 * one that is easy to get wrong: a batch is recorded by comparing the opening
 * and closing projects **by reference**, so a batch that changed nothing pushes
 * nothing, and a cancelled batch must be cancelled rather than ended.
 */
export interface VideoHistory {
  readonly present: VideoProject
  readonly canUndo: boolean
  readonly canRedo: boolean
  /** Apply any command, including `history/*`. Returns true if `present` changed. */
  apply(command: VideoCommand): boolean
}

/** A history over `initial`, keeping at most `cap` undo entries. */
export function createVideoHistory(
  initial: VideoProject,
  cap = VIDEO_HISTORY_CAP,
): VideoHistory {
  let past: VideoProject[] = []
  let future: VideoProject[] = []
  let present = initial
  let batchDepth = 0
  let batchBase: VideoProject | null = null

  function push(previous: VideoProject) {
    past.push(previous)
    if (past.length > cap) past = past.slice(past.length - cap)
    future = []
  }

  return {
    get present() {
      return present
    },
    get canUndo() {
      return past.length > 0
    },
    get canRedo() {
      return future.length > 0
    },
    apply(command: VideoCommand): boolean {
      switch (command.type) {
        case 'history/establish': {
          /*
            A new starting point, not a step away from the old one.

            Both stacks go, because an undo that crossed this boundary would
            restore a document the person never built — the editor as it was
            before it held anything. Refused mid-gesture for the same reason
            undo is: a half-applied drag has nothing coherent to establish.
          */
          if (batchDepth > 0) return false
          const next = command.project
          past = []
          future = []
          const changed = present !== next
          present = next
          return changed
        }
        case 'history/undo': {
          // Never mid-gesture: undoing into a half-applied drag would leave the
          // interaction operating on a state the user never saw.
          if (batchDepth > 0) return false
          const previous = past.pop()
          if (!previous) return false
          future.push(present)
          present = previous
          return true
        }
        case 'history/redo': {
          if (batchDepth > 0) return false
          const next = future.pop()
          if (!next) return false
          past.push(present)
          present = next
          return true
        }
        case 'history/beginBatch': {
          if (batchDepth === 0) batchBase = present
          batchDepth++
          return false
        }
        case 'history/endBatch': {
          if (batchDepth === 0) return false
          batchDepth--
          if (batchDepth === 0) {
            // Structural, not by reference. Every intermediate command produced
            // a fresh project object, so a drag that ended where it started is
            // reference-different and content-identical — and recording that
            // gives the user an undo step that visibly does nothing. Reference
            // equality is the reducer's promise about a *single* no-op command;
            // it says nothing about the net effect of twenty.
            if (batchBase && batchBase !== present && !equalValue(batchBase, present)) {
              push(batchBase)
            }
            batchBase = null
          }
          return false
        }
        case 'history/cancelBatch': {
          if (batchDepth === 0 || !batchBase) return false
          const changed = present !== batchBase
          present = batchBase
          batchBase = null
          batchDepth = 0
          return changed
        }
        default: {
          const next = reduceVideo(present, command)
          if (next === present) return false
          if (batchDepth === 0) push(present)
          // Inside a batch the base was captured at beginBatch; intermediate
          // states are deliberately not recorded.
          present = next
          return true
        }
      }
    },
  }
}
