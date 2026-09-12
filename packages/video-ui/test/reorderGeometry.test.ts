import {
  createVideoClip,
  createVideoProject,
  createVideoStore,
  MICROS_PER_SECOND,
  type VideoStore,
} from '@pictor-sdk/video-core'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  anchorAt,
  canonicalRowX,
  cardUnderRowX,
  slotCentre,
  slotPitch,
  targetSlot,
  type ReorderRowMetrics,
} from '../src/reorderGeometry'
import { createReorderSession, type ReorderSession } from '../src/reorderSession'

/**
 * The reorder drag, in a coordinate space that holds still.
 *
 * Measured on a Pixel 7 against the release build: dragging the unique 17.949 s
 * card four slot-pitches to the **left** moved it one slot to the **right**.
 * Two compounding causes, both of them a value that moves while being used as a
 * reference — `locationX` inside the card the drag is moving, and the card's
 * live index fed back into its own next result.
 *
 * These tests are in row coordinates and exact indices. Durations are all
 * distinct on purpose: the first device attempt dragged a 10.000 s card between
 * two other 10.000 s cards, where landing on slot 1 and landing on slot 2
 * produce identical-looking rows. A test that cannot tell those apart cannot
 * detect the bug it exists to catch.
 */

const S = MICROS_PER_SECOND

/** The measured reference geometry: 56 dp cards, 14 dp gaps — pitch 70. */
const METRICS: ReorderRowMetrics = { cardWidth: 56, cardGap: 14, count: 6 }
const PITCH = slotPitch(METRICS)

/** The pointer sitting exactly on slot `i`'s centre, having grabbed centrally. */
const centreOf = (i: number) => slotCentre(i, METRICS)

describe('the row coordinate space', () => {
  it('derives a local x from an absolute x and the row origin', () => {
    expect(canonicalRowX(300, 120)).toBe(180)
  })

  it('is unaffected by where the row sits on screen', () => {
    // The same finger over the same card yields the same row x whether the row
    // starts at 0 or at 120 — which is the entire point of measuring an origin.
    const a = anchorAt('x', 2, canonicalRowX(120 + centreOf(2), 120), METRICS)
    const b = anchorAt('x', 2, canonicalRowX(0 + centreOf(2), 0), METRICS)
    expect(a.grabOffset).toBe(b.grabOffset)
    expect(targetSlot(a, canonicalRowX(120 + centreOf(4), 120), METRICS)).toBe(4)
    expect(targetSlot(b, canonicalRowX(0 + centreOf(4), 0), METRICS)).toBe(4)
  })

  it('places slot centres one pitch apart', () => {
    expect(slotCentre(0, METRICS)).toBe(28)
    expect(slotCentre(1, METRICS)).toBe(98)
    expect(PITCH).toBe(70)
  })
})

describe('which card a touch picked up', () => {
  /**
   * The row has to answer this for itself.
   *
   * The cards used to, via `Pressable`, and that is what capped every drag at
   * one slot: a press ends when the finger leaves its press rect, so the card's
   * own lifecycle terminates the drag almost immediately. A press lifecycle is
   * the wrong shape for a drag, so the row begins it — and the row must work out
   * which card was under the finger.
   */
  it('finds the card under a touch at each slot centre', () => {
    for (let i = 0; i < METRICS.count; i += 1) {
      expect(cardUnderRowX(centreOf(i), METRICS)).toBe(i)
    }
  })

  it('finds it at the very edges of a card', () => {
    expect(cardUnderRowX(0, METRICS)).toBe(0)
    expect(cardUnderRowX(METRICS.cardWidth, METRICS)).toBe(0)
    expect(cardUnderRowX(PITCH, METRICS)).toBe(1)
  })

  it('returns null in the gap between cards', () => {
    // Mid-gap: 56..70 belongs to no card.
    expect(cardUnderRowX(METRICS.cardWidth + 1, METRICS)).toBeNull()
    expect(cardUnderRowX(PITCH - 1, METRICS)).toBeNull()
  })

  it('returns null outside the row on either side', () => {
    expect(cardUnderRowX(-1, METRICS)).toBeNull()
    expect(cardUnderRowX(METRICS.count * PITCH, METRICS)).toBeNull()
    expect(cardUnderRowX(9999, METRICS)).toBeNull()
  })
})

describe('direction', () => {
  it('a leftward drag produces a lower slot', () => {
    const anchor = anchorAt('e', 4, centreOf(4), METRICS)
    expect(targetSlot(anchor, centreOf(4) - PITCH, METRICS)).toBe(3)
    expect(targetSlot(anchor, centreOf(4) - 2 * PITCH, METRICS)).toBe(2)
    expect(targetSlot(anchor, centreOf(4) - 4 * PITCH, METRICS)).toBe(0)
  })

  it('a rightward drag produces a higher slot', () => {
    const anchor = anchorAt('a', 0, centreOf(0), METRICS)
    expect(targetSlot(anchor, centreOf(0) + PITCH, METRICS)).toBe(1)
    expect(targetSlot(anchor, centreOf(0) + 3 * PITCH, METRICS)).toBe(3)
  })

  it('crosses many slots in both directions within one drag', () => {
    // One continuous drag: right to the end, back past the start, and out again.
    const anchor = anchorAt('c', 2, centreOf(2), METRICS)
    const path = [3, 4, 5, 4, 2, 1, 0, 1, 5].map((slot) =>
      targetSlot(anchor, centreOf(slot), METRICS),
    )
    expect(path).toEqual([3, 4, 5, 4, 2, 1, 0, 1, 5])
  })

  it('clamps at both ends instead of running off the row', () => {
    const anchor = anchorAt('a', 0, centreOf(0), METRICS)
    expect(targetSlot(anchor, centreOf(0) - 10 * PITCH, METRICS)).toBe(0)
    expect(targetSlot(anchor, centreOf(0) + 99 * PITCH, METRICS)).toBe(5)
  })

  it('carries the card by the offset it was grabbed with', () => {
    // Grabbed 20 dp right of centre: the card, not the finger, decides the slot,
    // so it does not jump a slot the instant it is picked up.
    const anchor = anchorAt('c', 2, centreOf(2) + 20, METRICS)
    expect(targetSlot(anchor, centreOf(2) + 20, METRICS)).toBe(2)
    expect(targetSlot(anchor, centreOf(2) + 20 + PITCH, METRICS)).toBe(3)
  })
})

describe('the moving-origin implementation, kept as a counter-example', () => {
  /**
   * The original calculation, reproduced exactly.
   *
   * `locationX` is relative to the dragged card, so after the project reorders,
   * the card has moved and the same finger reports a different local x. `from`
   * is the card's live index, which the reorder also changed.
   */
  const movingOriginSlot = (localX: number, liveIndex: number, count: number) =>
    Math.max(0, Math.min(count - 1, liveIndex + Math.round((localX - 56 / 2) / PITCH)))

  it('reports the wrong direction for a leftward drag', () => {
    // The device case: card at index 4, dragged four pitches left. After the
    // first move lands, the card has travelled with the reorder, so `locationX`
    // is measured from a new origin and `liveIndex` is already stale.
    let liveIndex = 4
    // The finger is now to the left of the card it grabbed, so within the card's
    // own box the touch reads as a *large* local x once the card has slid left
    // past it — the sign inverts.
    const localX = 56 + PITCH
    liveIndex = movingOriginSlot(localX, liveIndex, 6)
    expect(liveIndex).toBe(5) // moved right, having been dragged left
    expect(liveIndex).toBeGreaterThan(4)
  })

  it('disagrees with the fixed-row answer for the same gesture', () => {
    const anchor = anchorAt('e', 4, centreOf(4), METRICS)
    const correct = targetSlot(anchor, centreOf(4) - 4 * PITCH, METRICS)
    const buggy = movingOriginSlot(56 + PITCH, 4, 6)
    expect(correct).toBe(0)
    expect(buggy).not.toBe(correct)
  })

  it('drifts further with every applied move, because it feeds back', () => {
    // Held finger, repeated frames: a correct implementation is idempotent, the
    // old one walks away because its own output is its next input.
    const anchor = anchorAt('c', 2, centreOf(2), METRICS)
    const held = centreOf(2) + PITCH
    expect([1, 2, 3].map(() => targetSlot(anchor, held, METRICS))).toEqual([3, 3, 3])

    let live = 2
    const drift = [1, 2, 3].map(() => {
      live = movingOriginSlot(56 + PITCH, live, 6)
      return live
    })
    expect(new Set(drift).size).toBeGreaterThan(1)
  })
})

describe('the anchor survives live reordering', () => {
  it('does not change when the project reorders under it', () => {
    const anchor = anchorAt('e', 4, centreOf(4), METRICS)
    const before = { ...anchor }
    // Whatever the store does in between, the anchor is a captured value.
    targetSlot(anchor, centreOf(1), METRICS)
    targetSlot(anchor, centreOf(0), METRICS)
    expect(anchor).toEqual(before)
  })

  it('gives the same slot for the same finger position every time', () => {
    const anchor = anchorAt('e', 4, centreOf(4), METRICS)
    const at = centreOf(2)
    expect(targetSlot(anchor, at, METRICS)).toBe(2)
    expect(targetSlot(anchor, at, METRICS)).toBe(2)
    expect(targetSlot(anchor, at, METRICS)).toBe(2)
  })
})

/**
 * Geometry driving the real session, on the device's own timeline.
 *
 * Six clips with the durations measured on the Pixel 7, including the unique
 * 17.949 s card the device test uses. Exact ids are asserted throughout — the
 * two 10.000 s and two 6.000 s clips would otherwise mask an off-by-one.
 */
describe('a drag end to end', () => {
  const S6 = [
    ['a', 10] as const,
    ['b', 6] as const,
    ['c', 10] as const,
    ['d', 6] as const,
    ['e', 17.949] as const,
    ['f', 8.446] as const,
  ]

  let store: VideoStore
  let session: ReorderSession
  const order = () => store.getState().project.clips.map((c) => c.id)

  beforeEach(() => {
    store = createVideoStore(
      createVideoProject({
        clips: S6.map(([id, secs]) =>
          createVideoClip('video', id, { duration: Math.round(secs * S) }, { id }),
        ),
      }),
    )
    session = createReorderSession(store)
  })

  /** One drag, expressed as the slots the finger passes over. */
  const drag = (clipId: string, fromIndex: number, slots: number[]) => {
    const anchor = anchorAt(clipId, fromIndex, centreOf(fromIndex), METRICS)
    session.begin(clipId)
    for (const slot of slots) {
      session.moveTo(targetSlot(anchor, centreOf(slot), METRICS))
    }
    return anchor
  }

  it('moves the unique card two slots left, to exact indices', () => {
    drag('e', 4, [3, 2])
    session.commit()
    expect(order()).toEqual(['a', 'b', 'e', 'c', 'd', 'f'])
  })

  it('moves it back to the right afterwards', () => {
    drag('e', 4, [3, 2])
    session.commit()
    drag('e', 2, [3, 4])
    session.commit()
    expect(order()).toEqual(['a', 'b', 'c', 'd', 'e', 'f'])
  })

  it('records one entry for a drop, and undo and redo are each one step', () => {
    drag('e', 4, [3, 2, 1, 0])
    session.commit()
    expect(order()).toEqual(['e', 'a', 'b', 'c', 'd', 'f'])

    store.dispatch({ type: 'history/undo' })
    expect(order()).toEqual(['a', 'b', 'c', 'd', 'e', 'f'])

    store.dispatch({ type: 'history/redo' })
    expect(order()).toEqual(['e', 'a', 'b', 'c', 'd', 'f'])

    // One entry, not one per slot crossed: a second undo has nothing to undo.
    store.dispatch({ type: 'history/undo' })
    expect(store.getState().canUndo).toBe(false)
  })

  it('records nothing when the drag returns to where it started', () => {
    drag('e', 4, [2, 0, 3, 4])
    session.commit()
    expect(order()).toEqual(['a', 'b', 'c', 'd', 'e', 'f'])
    expect(store.getState().canUndo).toBe(false)
  })

  it('restores the original order when the drag is cancelled', () => {
    drag('e', 4, [1, 0])
    expect(order()).toEqual(['e', 'a', 'b', 'c', 'd', 'f'])
    session.cancel()
    expect(order()).toEqual(['a', 'b', 'c', 'd', 'e', 'f'])
    expect(store.getState().canUndo).toBe(false)
  })

  it('ignores a second pointer rather than re-anchoring mid-drag', () => {
    const anchor = drag('e', 4, [2])
    // A second finger lands on another card: the session refuses it, and the
    // first anchor is the one that keeps deciding.
    session.begin('a')
    expect(session.activeId).toBe('e')
    session.moveTo(targetSlot(anchor, centreOf(0), METRICS))
    session.commit()
    expect(order()).toEqual(['e', 'a', 'b', 'c', 'd', 'f'])
  })

  it('keeps the anchor index even after the card has moved twice', () => {
    // `fromIndex` stays 4 while the clip is really at 2, and the next target is
    // still computed from the finger, not from where the reorder put the card.
    const anchor = anchorAt('e', 4, centreOf(4), METRICS)
    session.begin('e')
    session.moveTo(targetSlot(anchor, centreOf(2), METRICS))
    expect(order().indexOf('e')).toBe(2)
    expect(anchor.fromIndex).toBe(4)
    session.moveTo(targetSlot(anchor, centreOf(5), METRICS))
    expect(order().indexOf('e')).toBe(5)
    session.commit()
    expect(order()).toEqual(['a', 'b', 'c', 'd', 'f', 'e'])
  })
})
