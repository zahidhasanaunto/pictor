import { reduce } from './reducer'
import { type Command, type EditorDocument } from './types'

/** Cap past-stack length so a long session can't grow memory unbounded. */
export const HISTORY_CAP = 100

/**
 * Undo/redo over whole documents.
 *
 * Entries are documents, not diffs — they are small, structurally shared, and
 * it means undo cannot drift from the state it claims to restore. Batches nest,
 * so a gesture is one entry however many commands it dispatched.
 */
export interface History {
  readonly present: EditorDocument
  readonly canUndo: boolean
  readonly canRedo: boolean
  /** Apply any command, including history/*. Returns true if `present` changed. */
  apply(cmd: Command): boolean
}

/**
 * History is a wrapper around the pure reducer keeping past/future stacks of
 * whole documents — structural sharing makes this cheap. begin/endBatch
 * collapse a gesture into a single undo step.
 */
export function createHistory(initial: EditorDocument, cap = HISTORY_CAP): History {
  let past: EditorDocument[] = []
  let future: EditorDocument[] = []
  let present = initial
  let batchDepth = 0
  let batchBase: EditorDocument | null = null

  function push(prev: EditorDocument) {
    past.push(prev)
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
    apply(cmd: Command): boolean {
      switch (cmd.type) {
        case 'history/undo': {
          if (batchDepth > 0) return false // no undo mid-gesture
          const prev = past.pop()
          if (!prev) return false
          future.push(present)
          present = prev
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
            if (batchBase && batchBase !== present) push(batchBase)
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
          const next = reduce(present, cmd)
          if (next === present) return false
          if (batchDepth === 0) push(present)
          // during a batch the base was captured at beginBatch; intermediate
          // states are deliberately not recorded.
          present = next
          return true
        }
      }
    },
  }
}
