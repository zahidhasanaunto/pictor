import {
  createVideoClip,
  createVideoProject,
  createVideoStore,
  MICROS_PER_SECOND,
  type VideoStore,
} from '@pictor-sdk/video-core'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createReorderDrag, type ReorderDrag } from '../src/reorderDrag'
import { slotCentre, slotPitch, type ReorderRowMetrics } from '../src/reorderGeometry'
import { createReorderSession } from '../src/reorderSession'

/**
 * The drag controller: anchor once, refuse a second pointer, paint twice.
 *
 * The paint flag is the part that needs a counter rather than an eyeball. It
 * used to be a ref, so the dragged card's border never appeared — mutating a ref
 * does not render. Making it state fixes the repaint but invites the opposite
 * defect: setting it per move would re-render the whole row on every frame of
 * every drag. Neither failure is visible in a screenshot of a finished drag, so
 * both are asserted here as call counts.
 */

const S = MICROS_PER_SECOND
const METRICS: ReorderRowMetrics = { cardWidth: 56, cardGap: 14, count: 6 }
const PITCH = slotPitch(METRICS)
const centreOf = (i: number) => slotCentre(i, METRICS)

const IDS = ['a', 'b', 'c', 'd', 'e', 'f']

let store: VideoStore
let drag: ReorderDrag
let painted: ReturnType<typeof vi.fn>

const order = () => store.getState().project.clips.map((c) => c.id)

beforeEach(() => {
  store = createVideoStore(
    createVideoProject({
      clips: IDS.map((id, i) =>
        createVideoClip('video', id, { duration: (i + 2) * S }, { id }),
      ),
    }),
  )
  painted = vi.fn()
  drag = createReorderDrag(createReorderSession(store), painted)
})

describe('the dragging visual state', () => {
  it('enters on pick-up and exits on drop', () => {
    expect(drag.draggingId).toBeNull()
    drag.begin('e', 4, centreOf(4), METRICS)
    expect(drag.draggingId).toBe('e')
    expect(painted).toHaveBeenLastCalledWith('e')

    drag.end()
    expect(drag.draggingId).toBeNull()
    expect(painted).toHaveBeenLastCalledWith(null)
  })

  it('exits on cancel too, so no card stays highlighted after an interruption', () => {
    drag.begin('e', 4, centreOf(4), METRICS)
    drag.cancel()
    expect(drag.draggingId).toBeNull()
    expect(painted).toHaveBeenLastCalledWith(null)
  })

  it('changes exactly twice across a drag over five slots', () => {
    // The whole point: a repaint per move would be 7 calls, a ref would be 0.
    drag.begin('e', 4, centreOf(4), METRICS)
    for (const slot of [3, 2, 1, 0, 1]) drag.move('e', centreOf(slot), METRICS)
    drag.end()
    expect(painted).toHaveBeenCalledTimes(2)
    expect(painted.mock.calls.map((c) => c[0])).toEqual(['e', null])
  })

  it('does not repaint for a move that belongs to another card', () => {
    drag.begin('e', 4, centreOf(4), METRICS)
    painted.mockClear()
    drag.move('a', centreOf(0), METRICS)
    expect(painted).not.toHaveBeenCalled()
    expect(order().indexOf('e')).toBe(4)
  })

  it('emits nothing at all when nothing is dragged', () => {
    drag.move('a', centreOf(0), METRICS)
    drag.end()
    drag.cancel()
    expect(painted).not.toHaveBeenCalled()
  })
})

describe('a whole gesture is followed, not just its first move', () => {
  /**
   * Measured on the device, after the geometry was already correct: every drag
   * advanced exactly **one** slot, whether the finger crossed two pitches or
   * three. The handler was bound to the card, the live reorder moved that card
   * in the view hierarchy, and React Native stopped delivering moves to it — so
   * only the first survived. Direction was right and distance was ignored.
   *
   * The controller cannot see views, so what it can guarantee is that *given*
   * the moves, it keeps following. The row owning the handler is what actually
   * delivers them; this pins the half that is testable in Node.
   */
  it('keeps moving for the whole stream of moves', () => {
    drag.begin('e', 4, centreOf(4), METRICS)
    const seen = [3, 2, 1, 0].map((slot) => {
      drag.move('e', centreOf(slot), METRICS)
      return order().indexOf('e')
    })
    expect(seen).toEqual([3, 2, 1, 0])
  })

  it('lands where the finger ended, not one slot in', () => {
    // The device symptom, as an assertion: a three-pitch drag must be three.
    drag.begin('e', 4, centreOf(4), METRICS)
    for (const slot of [3, 2, 1]) drag.move('e', centreOf(slot), METRICS)
    drag.end()
    expect(order()).toEqual(['a', 'e', 'b', 'c', 'd', 'f'])
  })

  it('reaches the far end when the finger crosses the whole row', () => {
    drag.begin('a', 0, centreOf(0), METRICS)
    for (const slot of [1, 2, 3, 4, 5]) drag.move('a', centreOf(slot), METRICS)
    drag.end()
    expect(order()).toEqual(['b', 'c', 'd', 'e', 'f', 'a'])
  })
})

describe('the anchor is captured once', () => {
  it('keeps its start index while the card moves under it', () => {
    drag.begin('e', 4, centreOf(4), METRICS)
    drag.move('e', centreOf(1), METRICS)
    expect(order().indexOf('e')).toBe(1)
    expect(drag.anchor?.fromIndex).toBe(4)
  })

  it('is idempotent: the same finger position re-applied changes nothing', () => {
    drag.begin('e', 4, centreOf(4), METRICS)
    const held = centreOf(2)
    drag.move('e', held, METRICS)
    const after = order()
    drag.move('e', held, METRICS)
    drag.move('e', held, METRICS)
    expect(order()).toEqual(after)
  })

  it('carries a card grabbed off-centre without jumping on pick-up', () => {
    drag.begin('e', 4, centreOf(4) + PITCH / 2 - 1, METRICS)
    drag.move('e', centreOf(4) + PITCH / 2 - 1, METRICS)
    expect(order().indexOf('e')).toBe(4)
  })
})

describe('a second pointer', () => {
  it('is refused, leaving the first drag in charge', () => {
    drag.begin('e', 4, centreOf(4), METRICS)
    drag.begin('a', 0, centreOf(0), METRICS)
    expect(drag.draggingId).toBe('e')
    expect(drag.anchor?.fromIndex).toBe(4)
  })

  it('does not re-anchor, so the card is not teleported by the other finger', () => {
    drag.begin('e', 4, centreOf(4), METRICS)
    drag.begin('a', 0, centreOf(0), METRICS)
    drag.move('e', centreOf(3), METRICS)
    drag.end()
    expect(order()).toEqual(['a', 'b', 'c', 'e', 'd', 'f'])
  })

  it('emits one enter, not two', () => {
    drag.begin('e', 4, centreOf(4), METRICS)
    drag.begin('a', 0, centreOf(0), METRICS)
    expect(painted).toHaveBeenCalledTimes(1)
  })
})

describe('the controller and the session agree', () => {
  it('holds no anchor when the session refuses an unknown clip', () => {
    // Otherwise the row paints a highlight for a card that is not being dragged,
    // and the next drop commits a batch that was never opened.
    drag.begin('gone', 0, centreOf(0), METRICS)
    expect(drag.draggingId).toBeNull()
    expect(painted.mock.calls.map((c) => c[0])).toEqual(['gone', null])
  })

  it('commits one entry, and undo and redo are each one step', () => {
    drag.begin('e', 4, centreOf(4), METRICS)
    for (const slot of [3, 2, 1, 0]) drag.move('e', centreOf(slot), METRICS)
    drag.end()
    expect(order()).toEqual(['e', 'a', 'b', 'c', 'd', 'f'])

    store.dispatch({ type: 'history/undo' })
    expect(order()).toEqual(IDS)
    store.dispatch({ type: 'history/redo' })
    expect(order()).toEqual(['e', 'a', 'b', 'c', 'd', 'f'])
    store.dispatch({ type: 'history/undo' })
    expect(store.getState().canUndo).toBe(false)
  })

  it('records nothing for a drag that returns to its origin', () => {
    drag.begin('e', 4, centreOf(4), METRICS)
    for (const slot of [0, 2, 5, 4]) drag.move('e', centreOf(slot), METRICS)
    drag.end()
    expect(order()).toEqual(IDS)
    expect(store.getState().canUndo).toBe(false)
  })

  it('restores the pre-drag order on an unmount mid-drag', () => {
    drag.begin('e', 4, centreOf(4), METRICS)
    drag.move('e', centreOf(0), METRICS)
    expect(order()).not.toEqual(IDS)
    // What the sheet's unmount effect calls.
    drag.cancel()
    expect(order()).toEqual(IDS)
    expect(store.getState().canUndo).toBe(false)
  })

  it('leaves no open batch, so the next unrelated edit is its own entry', () => {
    drag.begin('e', 4, centreOf(4), METRICS)
    drag.move('e', centreOf(2), METRICS)
    drag.cancel()

    store.transact(() => {
      store.dispatch({ type: 'clip/remove', id: 'a' })
    })
    store.dispatch({ type: 'history/undo' })
    expect(order()).toEqual(IDS)
  })
})
