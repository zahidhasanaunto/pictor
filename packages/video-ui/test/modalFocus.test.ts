import { describe, expect, it, vi } from 'vitest'
import { createModalFocusCoordinator } from '../src/modalFocus'

/**
 * Focus into a modal, once, at the right moment.
 *
 * Every case here is a lifecycle race that ordinary use produces: closing a
 * modal while it is still opening, a selection disappearing under a pending
 * request, a screen unmounting mid-animation. Each has a wrong answer that
 * moves focus somewhere the person did not go — and to someone who cannot see
 * the screen, a focus jump is indistinguishable from the app doing something
 * else entirely.
 */

const coordinator = () => {
  const focused: string[] = []
  return { focused, c: createModalFocusCoordinator({ focus: (key) => focused.push(key) }) }
}

describe('waiting for both facts', () => {
  it('does not focus on show alone', () => {
    const { focused, c } = coordinator()
    c.open('row:a')
    c.shown()
    // A focus request lands nowhere if the view is not laid out, and fails
    // silently when it does — which reads as "the modal did not open".
    expect(focused).toEqual([])
  })

  it('does not focus on layout alone', () => {
    const { focused, c } = coordinator()
    c.open('row:a')
    c.laidOut('row:a')
    expect(focused).toEqual([])
  })

  it('focuses when both have arrived, shown first', () => {
    const { focused, c } = coordinator()
    c.open('row:a')
    c.shown()
    c.laidOut('row:a')
    expect(focused).toEqual(['row:a'])
  })

  it('focuses when both have arrived, laid out first', () => {
    const { focused, c } = coordinator()
    c.open('row:a')
    // A modal can lay its content out before the window reports showing, and
    // does on a warm start.
    c.laidOut('row:a')
    c.shown()
    expect(focused).toEqual(['row:a'])
  })

  it('ignores rows that are not the target', () => {
    const { focused, c } = coordinator()
    c.open('row:b')
    c.shown()
    c.laidOut('row:a')
    c.laidOut('row:c')
    expect(focused).toEqual([])
    c.laidOut('row:b')
    expect(focused).toEqual(['row:b'])
  })

  it('focuses exactly once, however many layouts follow', () => {
    const { focused, c } = coordinator()
    c.open('row:a')
    c.shown()
    for (let i = 0; i < 5; i += 1) c.laidOut('row:a')
    expect(focused).toEqual(['row:a'])
  })
})

describe('closing while it is still opening', () => {
  it('cancels a pending request', () => {
    const { focused, c } = coordinator()
    c.open('row:a')
    c.shown()
    // Back pressed before the content laid out.
    c.close()
    c.laidOut('row:a')
    expect(focused).toEqual([])
    expect(c.pending).toBeNull()
  })

  it('survives rapid open, close, open', () => {
    const { focused, c } = coordinator()
    c.open('row:a')
    c.close()
    c.open('row:b')
    c.shown()
    c.laidOut('row:b')
    // Only the live request is delivered; the abandoned one leaves nothing
    // behind to fire later.
    expect(focused).toEqual(['row:b'])
  })

  it('does not deliver a stale layout after reopening on a new target', () => {
    const { focused, c } = coordinator()
    c.open('row:a')
    c.shown()
    c.close()
    c.open('row:b')
    c.shown()
    c.laidOut('row:a')
    expect(focused).toEqual([])
    c.laidOut('row:b')
    expect(focused).toEqual(['row:b'])
  })
})

describe('the target disappearing while it opens', () => {
  it('retargets a pending request', () => {
    const { focused, c } = coordinator()
    c.open('row:a')
    c.shown()
    // The selected clip was deleted elsewhere before the modal finished
    // opening: focusing nothing would leave a person in a window with no cursor.
    c.retarget('row:b')
    c.laidOut('row:b')
    expect(focused).toEqual(['row:b'])
  })

  it('refuses to retarget after focus has already landed', () => {
    const { focused, c } = coordinator()
    c.open('row:a')
    c.shown()
    c.laidOut('row:a')
    c.retarget('row:b')
    c.laidOut('row:b')
    // Moving focus out from under someone already reading is worse than
    // leaving it where they are.
    expect(focused).toEqual(['row:a'])
  })

  it('does nothing when there is nothing pending', () => {
    const { focused, c } = coordinator()
    c.retarget('row:b')
    c.shown()
    c.laidOut('row:b')
    expect(focused).toEqual([])
  })
})

describe('unmounting', () => {
  it('cancels a pending request permanently', () => {
    const { focused, c } = coordinator()
    c.open('row:a')
    c.shown()
    c.dispose()
    c.laidOut('row:a')
    expect(focused).toEqual([])
  })

  it('refuses to reopen after disposal', () => {
    const { focused, c } = coordinator()
    c.dispose()
    c.open('row:a')
    c.shown()
    c.laidOut('row:a')
    expect(focused).toEqual([])
    expect(c.pending).toBeNull()
  })

  it('is safe to dispose twice', () => {
    const { c } = coordinator()
    c.open('row:a')
    expect(() => {
      c.dispose()
      c.dispose()
    }).not.toThrow()
  })
})

describe('what is still awaited', () => {
  it('reports the pending target until it is delivered', () => {
    const { c } = coordinator()
    expect(c.pending).toBeNull()
    c.open('row:a')
    expect(c.pending).toEqual({ key: 'row:a' })
    c.shown()
    c.laidOut('row:a')
    expect(c.pending).toBeNull()
  })

  it('never calls focus without an open', () => {
    const focus = vi.fn()
    const c = createModalFocusCoordinator({ focus })
    c.shown()
    c.laidOut('row:a')
    expect(focus).not.toHaveBeenCalled()
  })
})
