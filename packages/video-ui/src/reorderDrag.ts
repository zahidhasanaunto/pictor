import {
  anchorAt,
  targetSlot,
  type ReorderDragAnchor,
  type ReorderRowMetrics,
} from './reorderGeometry'
import type { ReorderSession } from './reorderSession'

/**
 * One drag's state machine, apart from React.
 *
 * The sheet needs three things that a component body is a bad place to keep:
 * an anchor captured exactly once, a second pointer refused rather than
 * re-anchored, and a paint flag that changes twice per drag and not once per
 * frame. Holding those inline is how the previous version got them wrong — the
 * flag was a ref, so the dragged card's border never repainted at all, because
 * mutating a ref does not render.
 *
 * Pulling it out makes each of those an assertion instead of a hope. In
 * particular `onDraggingChange` can be *counted*: a drag across five slots must
 * emit twice, and a test can say so, where "does not re-render per move" is
 * otherwise a claim nobody checks.
 *
 * @experimental
 */

/** @experimental */
export interface ReorderDrag {
  /** The clip being dragged, for painting. Null between drags. */
  readonly draggingId: string | null
  /** The captured anchor, or null. Exposed for assertions and diagnostics. */
  readonly anchor: ReorderDragAnchor | null
  /**
   * Pick a card up at a canonical row x. A second pointer is ignored: the drag
   * already running keeps its anchor.
   */
  begin(clipId: string, index: number, pointerRowX: number, metrics: ReorderRowMetrics): void
  /** Follow the finger. Ignored unless `clipId` is the card being dragged. */
  move(clipId: string, pointerRowX: number, metrics: ReorderRowMetrics): void
  /** Drop. One history entry, or none if the order came back to where it began. */
  end(): void
  /** Abandon — an unmount, or an interruption. Restores the pre-drag order. */
  cancel(): void
}

/** @experimental */
export function createReorderDrag(
  session: ReorderSession,
  onDraggingChange: (clipId: string | null) => void,
): ReorderDrag {
  let anchor: ReorderDragAnchor | null = null

  const clear = () => {
    if (anchor === null) return false
    anchor = null
    onDraggingChange(null)
    return true
  }

  return {
    get draggingId() {
      return anchor === null ? null : anchor.clipId
    },
    get anchor() {
      return anchor
    },

    begin(clipId, index, pointerRowX, metrics) {
      // Refused, not re-anchored. Re-anchoring mid-drag would silently adopt the
      // second finger's position as the origin and teleport the card.
      if (anchor !== null) return
      anchor = anchorAt(clipId, index, pointerRowX, metrics)
      onDraggingChange(clipId)
      session.begin(clipId)
      // The session is the authority on whether a drag really started; if it
      // refused (an id that is not in the project), do not hold a dangling anchor.
      if (session.activeId !== clipId) clear()
    },

    move(clipId, pointerRowX, metrics) {
      // By id, never by index: the dragged card's index changes underneath the
      // drag, and letting that reach the calculation is the original defect.
      if (anchor === null || anchor.clipId !== clipId) return
      session.moveTo(targetSlot(anchor, pointerRowX, metrics))
    },

    end() {
      if (!clear()) return
      session.commit()
    },

    cancel() {
      if (!clear()) return
      session.cancel()
    },
  }
}
