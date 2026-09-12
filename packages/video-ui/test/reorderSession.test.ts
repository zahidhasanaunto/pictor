import {
  createVideoClip,
  createVideoProject,
  createVideoStore,
  MICROS_PER_SECOND,
  type VideoStore,
} from '@pictor-sdk/video-core'
import { beforeEach, describe, expect, it } from 'vitest'
import { createReorderSession, type ReorderSession } from '../src/reorderSession'

const S = MICROS_PER_SECOND

function clip(id: string, seconds: number) {
  return createVideoClip('video', id, { duration: seconds * S }, { id })
}

let store: VideoStore
let session: ReorderSession

const order = () => store.getState().project.clips.map((c) => c.id)

beforeEach(() => {
  store = createVideoStore(
    createVideoProject({ clips: [clip('a', 4), clip('b', 6), clip('c', 2)] }),
  )
  session = createReorderSession(store)
})

describe('a reorder applies live and records once', () => {
  it('moves the project as the drag moves, not only on drop', () => {
    // The cards and the preview have to agree during the gesture. If the
    // project only changed on release, the cards would be leading a timeline
    // that had not moved yet.
    session.begin('a')
    session.moveTo(2)
    expect(order()).toEqual(['b', 'c', 'a'])
    expect(session.activeId).toBe('a')
  })

  it('records exactly one entry for a completed drag', () => {
    session.begin('a')
    // Every position the finger crossed, as a real drag would report them.
    session.moveTo(1)
    session.moveTo(2)
    session.moveTo(1)
    session.moveTo(2)
    session.commit()
    expect(order()).toEqual(['b', 'c', 'a'])

    store.dispatch({ type: 'history/undo' })
    expect(order(), 'one undo must reverse the whole gesture').toEqual(['a', 'b', 'c'])
    expect(store.getState().canUndo, 'and there must be nothing left behind').toBe(false)
  })

  it('records nothing when a drag ends where it started', () => {
    session.begin('a')
    session.moveTo(2)
    session.moveTo(0)
    session.commit()
    expect(order()).toEqual(['a', 'b', 'c'])
    // Undo must not gain a step that does nothing visible.
    expect(store.getState().canUndo).toBe(false)
  })
})

describe('an unfinished drag leaves nothing behind', () => {
  it('restores the pre-drag order when cancelled', () => {
    session.begin('c')
    session.moveTo(0)
    expect(order()).toEqual(['c', 'a', 'b'])

    session.cancel()
    expect(order(), 'an abandoned drag is not a half-finished edit').toEqual([
      'a',
      'b',
      'c',
    ])
    expect(store.getState().canUndo).toBe(false)
    expect(session.activeId).toBeNull()
  })

  it('is what an unmount mid-drag must do', () => {
    // The component calls cancel on teardown. Without it the project would keep
    // a rearrangement the user never completed and cannot name in an undo list.
    session.begin('b')
    session.moveTo(2)
    session.cancel()
    expect(order()).toEqual(['a', 'b', 'c'])
  })

  it('leaves no open batch behind, so the next edit is its own entry', () => {
    session.begin('a')
    session.moveTo(1)
    session.cancel()

    store.dispatch({ type: 'clip/remove', id: 'b' })
    expect(order()).toEqual(['a', 'c'])
    store.dispatch({ type: 'history/undo' })
    expect(order(), 'the removal must undo alone').toEqual(['a', 'b', 'c'])
  })
})

describe('the session refuses what would corrupt it', () => {
  it('ignores a second pick-up while a drag is running', () => {
    // A second pointer must not open a batch nobody closes.
    session.begin('a')
    session.begin('b')
    expect(session.activeId).toBe('a')
    session.moveTo(2)
    session.commit()
    expect(order()).toEqual(['b', 'c', 'a'])
    store.dispatch({ type: 'history/undo' })
    expect(order()).toEqual(['a', 'b', 'c'])
  })

  it('ignores a clip that is not there', () => {
    session.begin('ghost')
    expect(session.activeId).toBeNull()
    // And no batch was opened, so an ordinary edit still records normally.
    store.dispatch({ type: 'clip/remove', id: 'a' })
    store.dispatch({ type: 'history/undo' })
    expect(order()).toEqual(['a', 'b', 'c'])
  })

  it('ignores moves and commits when nothing is being dragged', () => {
    session.moveTo(2)
    session.commit()
    session.cancel()
    expect(order()).toEqual(['a', 'b', 'c'])
    expect(store.getState().canUndo).toBe(false)
  })
})

describe('opening and closing the modal are not edits', () => {
  it('changes no history when a session is created and never used', () => {
    // The sheet is a view. Only drags are edits, which is why the reference can
    // have a Done button and no Cancel: leaving never happened as far as the
    // timeline is concerned.
    createReorderSession(store)
    expect(store.getState().canUndo).toBe(false)
    expect(order()).toEqual(['a', 'b', 'c'])
  })

  it('leaves one entry per completed drag across a whole session', () => {
    session.begin('a')
    session.moveTo(2)
    session.commit()

    session.begin('b')
    session.moveTo(2)
    session.commit()

    // Two drags, two entries — undone one gesture at a time.
    store.dispatch({ type: 'history/undo' })
    expect(order()).toEqual(['b', 'c', 'a'])
    store.dispatch({ type: 'history/undo' })
    expect(order()).toEqual(['a', 'b', 'c'])
    expect(store.getState().canUndo).toBe(false)
  })
})
