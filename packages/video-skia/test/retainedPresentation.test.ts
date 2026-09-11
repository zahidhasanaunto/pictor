import { describe, expect, it, vi } from 'vitest'

vi.mock('@shopify/react-native-skia', () => {
  /*
    A surface that records what was drawn into it.

    The real one needs a GPU context; what these tests pin is the ownership and
    ordering — which surface holds which frame, when they swap, and that a frame
    is copied out before the next acquisition can overwrite it.
  */
  let made = 0
  return {
    Skia: {
      Surface: {
        MakeOffscreen: (width: number, height: number) => {
          made += 1
          const surface = {
            id: made,
            width,
            height,
            drawn: [] as number[],
            getCanvas: () => ({ drawImage: (img: { pts: number }) => surface.drawn.push(img.pts) }),
            flush: () => {},
            makeImageSnapshot: () => ({ pts: surface.drawn[surface.drawn.length - 1] ?? -1 }),
          }
          return surface
        },
      },
    },
  }
})

const {
  emptyRetainedSlots,
  ensureRetainedSlots,
  promoteIfDue,
  retainAcquired,
} = await import('../src/retainedPresentation')

const MS = 1e6

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const frame = (pts: number) => ({ pts }) as any

describe('retained presentation', () => {
  it('allocates two surfaces and reports the bytes', () => {
    const slots = emptyRetainedSlots()
    expect(ensureRetainedSlots(slots, 1080, 1920)).toBe(true)
    // Two RGBA8 surfaces at project resolution, stated rather than estimated.
    expect(slots.bytes).toBe(1080 * 1920 * 4 * 2)
    expect(slots.front).not.toBe(slots.back)
  })

  it('reuses the allocation when the size has not changed', () => {
    const slots = emptyRetainedSlots()
    ensureRetainedSlots(slots, 640, 480)
    const front = slots.front
    ensureRetainedSlots(slots, 640, 480)
    expect(slots.front).toBe(front)
  })

  it('reallocates on a resize rather than reusing the wrong size', () => {
    const slots = emptyRetainedSlots()
    ensureRetainedSlots(slots, 640, 480)
    const front = slots.front
    ensureRetainedSlots(slots, 1080, 1920)
    expect(slots.front).not.toBe(front)
    expect(slots.bytes).toBe(1080 * 1920 * 4 * 2)
  })

  it('keeps showing the previous frame while the new one is early', () => {
    const slots = emptyRetainedSlots()
    ensureRetainedSlots(slots, 4, 4)

    retainAcquired(slots, frame(1000), 0, 1000)
    expect(promoteIfDue(slots, 0)).toBe(true)
    const shown = slots.frontImage

    // The next frame is acquired at once — the external texture is about to be
    // overwritten — but it is not due for another 20 ms.
    retainAcquired(slots, frame(2000), 100 * MS, 2000)
    expect(promoteIfDue(slots, 80 * MS)).toBe(false)
    // What composition consumes has not changed.
    expect(slots.frontImage).toBe(shown)

    expect(promoteIfDue(slots, 100 * MS)).toBe(true)
    expect(slots.frontImage).not.toBe(shown)
  })

  it('promotes at once when the producer set no schedule', () => {
    const slots = emptyRetainedSlots()
    ensureRetainedSlots(slots, 4, 4)
    retainAcquired(slots, frame(1000), 0, 1000)
    // Startup, a seek, or enforcement off: nothing to wait for.
    expect(promoteIfDue(slots, 0)).toBe(true)
  })

  it('counts a frame replaced before it was ever shown', () => {
    const slots = emptyRetainedSlots()
    ensureRetainedSlots(slots, 4, 4)
    retainAcquired(slots, frame(1000), 100 * MS, 1000)
    // The producer delivered faster than the schedule wants them presented.
    retainAcquired(slots, frame(2000), 133 * MS, 2000)
    expect(slots.skippedBeforeDue).toBe(1)
    // Counted, not hidden: it is a cadence fact, not a synchronisation one.
    expect(slots.backPtsUs).toBe(2000)
  })

  it('swaps rather than copying twice', () => {
    const slots = emptyRetainedSlots()
    ensureRetainedSlots(slots, 4, 4)
    const first = slots.front
    retainAcquired(slots, frame(1000), 0, 1000)
    promoteIfDue(slots, 0)
    // The back surface became the front; nothing was blitted to promote it.
    expect(slots.front).not.toBe(first)
    expect(slots.copies).toBe(1)
  })

  it('does nothing when Skia refused the surfaces', () => {
    const slots = emptyRetainedSlots()
    // Never allocated: the caller falls back to the external texture.
    retainAcquired(slots, frame(1000), 0, 1000)
    expect(slots.copies).toBe(0)
    expect(promoteIfDue(slots, 0)).toBe(false)
  })
})
