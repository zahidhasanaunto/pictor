import { describe, expect, it } from 'vitest'
import { releaseDisplayed, replaceDisplayed, type Displayed } from '../src/lifetime'

/**
 * The ordering rules for a borrowed frame. Both failures are silent: releasing
 * the buffer before disposing the image is a use-after-free on GPU memory, and
 * retiring the on-screen frame blanks the canvas.
 */

const frame = (slot: number): Displayed<string> => ({ slot, image: `img${slot}` })

describe('replacing the displayed frame', () => {
  it('hands back the previous frame when a different one arrives', () => {
    const result = replaceDisplayed(frame(1), frame(2))
    expect(result.next.slot).toBe(2)
    expect(result.release?.slot).toBe(1)
  })

  it('releases nothing when the same slot is selected again', () => {
    // Selection returning the same slot means "keep showing this". Releasing
    // here would free the frame that is on screen.
    const current = frame(1)
    const result = replaceDisplayed(current, frame(1))
    expect(result.release).toBeNull()
    expect(result.next).toBe(current)
  })

  it('releases nothing on the very first frame', () => {
    expect(replaceDisplayed(null, frame(1)).release).toBeNull()
  })

  it('pairs the image with its own slot, never a mismatched one', () => {
    // The image and the slot must travel together: disposing image A while
    // retiring slot B would leave one leaked and one freed too early.
    const result = replaceDisplayed(frame(7), frame(8))
    expect(result.release).toEqual({ slot: 7, image: 'img7' })
    expect(result.next).toEqual({ slot: 8, image: 'img8' })
  })
})

describe('teardown', () => {
  it('returns what is on screen so the caller can release it', () => {
    expect(releaseDisplayed(frame(3))?.slot).toBe(3)
  })

  it('returns nothing when nothing is shown', () => {
    expect(releaseDisplayed(null)).toBeNull()
  })
})
