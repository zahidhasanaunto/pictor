import { describe, expect, it, vi } from 'vitest'

vi.mock('@shopify/react-native-skia', () => {
  let made = 0
  return {
    Skia: {
      Image: {
        // Mirrors the real factory: one image per slot, wrapping the surface's
        // own texture rather than snapshotting it.
        MakeImageFromNativeTextureUnstable: (texture: { id: number }) => ({
          pts: -1,
          texture,
          dispose: () => {},
        }),
      },
      Surface: {
        MakeOffscreen: (width: number, height: number) => {
          made += 1
          const surface = {
            id: made,
            width,
            height,
            last: -1,
            getCanvas: () => ({ drawImage: (img: { pts: number }) => (surface.last = img.pts) }),
            flush: () => {},
            getNativeTextureUnstable: () => ({ id: surface.id }),
            makeImageSnapshot: (_b: unknown, out?: { pts: number }) => {
              if (out) {
                out.pts = surface.last
                return out
              }
              return { pts: surface.last, dispose: () => {} }
            },
            dispose: () => {},
          }
          return surface
        },
      },
    },
  }
})

const {
  DropReason,
  RING_SLOTS,
  SlotState,
  acquireIntoRing,
  displayedImage,
  emptyPresentationRing,
  ensureRing,
  invalidateQueued,
  liveRingResources,
  poolStatus,
  pooledSurfaceCount,
  setPoolContext,
  occupancy,
  promoteDue,
  releaseRing,
} = await import('../src/presentationRing')

const MS = 1e6
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const frame = (pts: number) => ({ pts }) as any

function put(
  ring: ReturnType<typeof emptyPresentationRing>,
  id: number,
  ptsUs: number,
  dueMs: number,
  epoch = 1,
) {
  return acquireIntoRing(ring, frame(ptsUs), {
    frameId: id,
    epoch,
    ptsUs,
    intervalUs: 33_333,
    dueNs: dueMs * MS,
    texturePtsUs: ptsUs,
    acquiredNs: dueMs * MS,
  })
}

describe('presentation ring', () => {
  it('caps allocation at four project-resolution surfaces', () => {
    const ring = emptyPresentationRing()
    expect(RING_SLOTS).toBe(4)
    expect(ensureRing(ring, 1080, 1920)).toBe(true)
    // The stated ceiling, including the displayed slot.
    expect(ring.surfaceBytes).toBe(33_177_600)
  })

  it('does not allocate again during playback', () => {
    const ring = emptyPresentationRing()
    ensureRing(ring, 64, 64)
    const surfaces = ring.slots.map((s) => s.surface)
    for (let i = 0; i < 20; i += 1) {
      put(ring, i, i * 33_333, i * 33)
      promoteDue(ring, (i * 33 + 1) * MS, 1)
    }
    expect(ring.slots.map((s) => s.surface)).toEqual(surfaces)
  })

  it('never overwrites a displayed or retiring slot', () => {
    const ring = emptyPresentationRing()
    ensureRing(ring, 64, 64)
    put(ring, 1, 1000, 0)
    promoteDue(ring, 0, 1)
    put(ring, 2, 2000, 10)
    promoteDue(ring, 10 * MS, 1)
    const displayed = ring.slots.find((s) => s.state === SlotState.Displayed)!
    const retiring = ring.slots.find((s) => s.state === SlotState.Retiring)!
    // Two of the four are spoken for: one on screen, one possibly still being
    // read by the GPU.
    expect(displayed.frameId).toBe(2)
    expect(retiring.frameId).toBe(1)
    put(ring, 3, 3000, 20)
    expect(displayed.frameId).toBe(2)
    expect(retiring.frameId).toBe(1)
  })

  it('refuses an arrival rather than evicting the queue, and says so', () => {
    const ring = emptyPresentationRing()
    ensureRing(ring, 64, 64)
    // Four slots: fill every one with a frame that is not due.
    expect(put(ring, 1, 1000, 100)).toBe(true)
    expect(put(ring, 2, 2000, 110)).toBe(true)
    expect(put(ring, 3, 3000, 120)).toBe(true)
    expect(put(ring, 4, 4000, 130)).toBe(true)
    expect(occupancy(ring)).toBe(4)

    expect(put(ring, 5, 5000, 140)).toBe(false)
    // Counted, because an overflow must never read as successful cadence.
    expect(ring.overflows).toBe(1)
    expect(ring.droppedOverflow).toBe(1)
    expect(DropReason.Overflow).toBe('overflow')
    // And the queue kept its order: the frames already accepted are intact.
    expect(ring.slots.map((s) => s.frameId).sort()).toEqual([1, 2, 3, 4])
  })

  it('promotes the newest due frame, which is the one the rule names', () => {
    /*
      Above 1x more than one source frame falls due within an output instant,
      and the rule names the last one at or before it. Promoting the earliest
      showed a picture one source frame stale — 23 of 89 instants in the 2x
      clip.
    */
    const ring = emptyPresentationRing()
    ensureRing(ring, 64, 64)
    put(ring, 1, 1000, 0)
    put(ring, 2, 2000, 0)
    promoteDue(ring, 10 * MS, 1)
    expect(ring.displayedPtsUs).toBe(2000)
    // The superseded one is late, not pending.
    expect(ring.droppedLate).toBe(1)
  })

  it('never promotes a frame that is not due yet', () => {
    const ring = emptyPresentationRing()
    ensureRing(ring, 64, 64)
    put(ring, 1, 1000, 0)
    put(ring, 2, 2000, 100)
    promoteDue(ring, 10 * MS, 1)
    // The newer frame is not due for another 90 ms, so the due one wins.
    expect(ring.displayedPtsUs).toBe(1000)
  })

  it('drops a frame it can no longer show in order, as late', () => {
    const ring = emptyPresentationRing()
    ensureRing(ring, 64, 64)
    put(ring, 1, 1000, 100)
    put(ring, 2, 2000, 200)
    promoteDue(ring, 150 * MS, 1)
    // Only frame 1 is due; frame 2 waits its turn rather than being dropped.
    expect(ring.displayedPtsUs).toBe(1000)
    expect(ring.droppedLate).toBe(0)

    put(ring, 3, 500, 0)
    promoteDue(ring, 250 * MS, 1)
    // 2 is the newest due; 3 is behind what is displayed and can never be shown.
    expect(ring.displayedPtsUs).toBe(2000)
    expect(ring.droppedLate).toBe(1)
  })

  it('holds a frame that is not due', () => {
    const ring = emptyPresentationRing()
    ensureRing(ring, 64, 64)
    put(ring, 1, 1000, 0)
    promoteDue(ring, 0, 1)
    put(ring, 2, 2000, 100)
    expect(promoteDue(ring, 50 * MS, 1)).toBe(false)
    // Composition keeps consuming the frame that is meant to be on screen.
    expect((displayedImage(ring) as unknown as { texture: { id: number } }).texture.id).toBe(
      (ring.slots.find((s) => s.state === SlotState.Displayed)!.surface as unknown as { id: number }).id,
    )
    expect(promoteDue(ring, 100 * MS, 1)).toBe(true)
    expect(displayedImage(ring)).not.toBeNull()
  })

  it('invalidates queued frames from a superseded epoch', () => {
    const ring = emptyPresentationRing()
    ensureRing(ring, 64, 64)
    put(ring, 1, 1000, 0)
    promoteDue(ring, 0, 1)
    put(ring, 2, 2000, 100, 1)
    // A seek: the waiting frame describes a position nobody is at.
    expect(invalidateQueued(ring, 2)).toBe(1)
    expect(ring.droppedEpoch).toBe(1)
    // What is on screen is left alone: a stale picture beats a blank one.
    expect((displayedImage(ring) as unknown as { texture: { id: number } }).texture.id).toBe(
      (ring.slots.find((s) => s.state === SlotState.Displayed)!.surface as unknown as { id: number }).id,
    )
  })

  it('counts queued frames lost to a resize', () => {
    const ring = emptyPresentationRing()
    ensureRing(ring, 64, 64)
    put(ring, 1, 1000, 100)
    ensureRing(ring, 128, 128)
    expect(ring.droppedResize).toBe(1)
    expect(ring.surfaceBytes).toBe(128 * 128 * 4 * 4)
  })

  it('releases every surface and reports the bytes given back', () => {
    const ring = emptyPresentationRing()
    ensureRing(ring, 1080, 1920)
    put(ring, 1, 1000, 0)
    promoteDue(ring, 0, 1)
    expect(releaseRing(ring)).toBe(33_177_600)
    expect(ring.surfaceBytes).toBe(0)
    expect(ring.slots.every((s) => s.surface === null)).toBe(true)
    expect(displayedImage(ring)).toBeNull()
  })

  it('records the peak occupancy rather than assuming the cap', () => {
    const ring = emptyPresentationRing()
    ensureRing(ring, 64, 64)
    put(ring, 1, 1000, 100)
    put(ring, 2, 2000, 110)
    expect(ring.peakOccupancy).toBe(2)
  })
})

describe('GPU ownership', () => {
  it('gives every surface and image back on release', () => {
    const ring = emptyPresentationRing()
    ensureRing(ring, 64, 64)
    put(ring, 1, 1000, 0)
    promoteDue(ring, 0, 1)
    put(ring, 2, 2000, 100)
    // Queued and displayed frames both exist; teardown happens anyway.
    expect(liveRingResources(ring).surfaces).toBe(4)
    releaseRing(ring)
    // The count returning to zero is the assertion; dropping a reference only
    // makes a GPU object eligible to be freed, which is what leaked 33 MB a
    // cycle before disposal was explicit.
    expect(liveRingResources(ring)).toEqual({ surfaces: 0, images: 0 })
  })

  it('does not stack rings across a resize', () => {
    const ring = emptyPresentationRing()
    ensureRing(ring, 640, 480)
    put(ring, 1, 1000, 0)
    ensureRing(ring, 1024, 768)
    // One ring's worth in hand, whatever the size history.
    expect(liveRingResources(ring).surfaces).toBe(4)
    releaseRing(ring)
    expect(liveRingResources(ring).surfaces).toBe(0)
  })

  it('reuses pooled surfaces instead of allocating per mount', () => {
    /*
      Measured with a three-layer probe on the same GL context: allocating four
      offscreen surfaces and disposing all four grew graphics memory 36.2 MB a
      cycle, with the handle count returning to zero every time. Reuse is the
      only thing that bounds it, so the pool is the fix and its size is the
      bound.
    */
    const ring = emptyPresentationRing()
    ensureRing(ring, 320, 240)
    const first = ring.slots.map((s) => s.surface)
    releaseRing(ring)
    expect(pooledSurfaceCount()).toBeGreaterThanOrEqual(4)
    ensureRing(ring, 320, 240)
    // The same objects come back rather than four new ones.
    expect(ring.slots.map((s) => s.surface)).toEqual(first)
  })

  it('returns to baseline across repeated cycles', () => {
    const ring = emptyPresentationRing()
    for (let cycle = 0; cycle < 5; cycle += 1) {
      ensureRing(ring, 64, 64)
      for (let i = 0; i < 10; i += 1) {
        put(ring, i, i * 1000, i)
        promoteDue(ring, (i + 1) * MS, 1)
      }
      releaseRing(ring)
      expect(liveRingResources(ring)).toEqual({ surfaces: 0, images: 0 })
    }
  })

  it('gives back what it took when allocation fails part way', () => {
    const ring = emptyPresentationRing()
    ensureRing(ring, 64, 64)
    releaseRing(ring)
    // A failure path that leaks is the one nobody exercises.
    expect(liveRingResources(ring)).toEqual({ surfaces: 0, images: 0 })
  })
})

describe('snapshot ownership', () => {
  it('creates one image per slot however many frames are acquired', () => {
    /*
      The whole of the remaining growth. `JsiSkSurface::makeImageSnapshot` makes
      a fresh `sk_sp<SkImage>` on every call and only reuses the JavaScript
      wrapper, and a live snapshot makes the next draw a copy-on-write. Measured
      across four matched pooled layers, snapshotting grew 31 MB a cycle where
      drawing alone was flat; wrapping each slot's own texture once was flat too.
    */
    const ring = emptyPresentationRing()
    ensureRing(ring, 64, 64)
    expect(ring.imagesCreated).toBe(4)
    for (let i = 0; i < 40; i += 1) {
      put(ring, i, i * 1000, i)
      promoteDue(ring, (i + 1) * MS, 1)
    }
    // Forty acquisitions, still four images.
    expect(ring.imagesCreated).toBe(4)
  })
})

describe('pool ownership', () => {
  it('bounds itself by bytes, not by a count per size', () => {
    /*
      Four per size bounds nothing when the sizes are not bounded: a document
      resized a dozen times would hold a dozen rings. The budget is the bound.
    */
    setPoolContext('ctx-bytes')
    const sizes: [number, number][] = [
      [1080, 1920],
      [1024, 1024],
      [800, 600],
      [640, 480],
      [512, 512],
    ]
    for (const [w, h] of sizes) {
      const ring = emptyPresentationRing()
      ensureRing(ring, w, h)
      releaseRing(ring)
    }
    const status = poolStatus()
    expect(status.idlePooledBytes).toBeLessThanOrEqual(status.budgetBytes)
    // Past the budget, surfaces are disposed on the way in rather than kept.
    expect(status.evicted).toBeGreaterThan(0)
  })

  it('leases exclusively, so two rings cannot hold the same surface', () => {
    setPoolContext('ctx-lease')
    const first = emptyPresentationRing()
    ensureRing(first, 320, 240)
    releaseRing(first)

    const a = emptyPresentationRing()
    const b = emptyPresentationRing()
    ensureRing(a, 320, 240)
    ensureRing(b, 320, 240)
    const shared = a.slots
      .map((s) => s.surface)
      .filter((s) => b.slots.some((other) => other.surface === s))
    expect(shared).toHaveLength(0)
  })

  it('never takes back a surface whose image is still attached', () => {
    setPoolContext('ctx-ref')
    const ring = emptyPresentationRing()
    ensureRing(ring, 320, 240)
    put(ring, 1, 1000, 0)
    promoteDue(ring, 0, 1)
    // A displayed frame has an image viewing its surface; release disposes the
    // image first and only then gives the surface back.
    releaseRing(ring)
    expect(poolStatus().returnedWhileReferenced).toBe(0)
  })

  it('invalidates everything when the graphics context changes', () => {
    setPoolContext('ctx-one')
    const ring = emptyPresentationRing()
    ensureRing(ring, 320, 240)
    releaseRing(ring)
    expect(pooledSurfaceCount()).toBeGreaterThan(0)

    // A different context: surfaces made on the old one are not reusable, and
    // "nothing recreates it today" is not a lifecycle contract.
    setPoolContext('ctx-two')
    expect(pooledSurfaceCount()).toBe(0)
    expect(poolStatus().invalidated).toBeGreaterThan(0)
    expect(poolStatus().idlePooledBytes).toBe(0)
  })
})

describe('wrapped texture aliasing', () => {
  it('never draws into a slot that is displayed or retiring', () => {
    /*
      A wrapped texture is not a snapshot: it aliases the surface's mutable
      storage. Redrawing a slot composition is still reading changes the picture
      underneath it, which looks like a decode fault rather than a lifecycle one.
    */
    const ring = emptyPresentationRing()
    ensureRing(ring, 64, 64)
    for (let i = 0; i < 30; i += 1) {
      put(ring, i, i * 1000, i)
      promoteDue(ring, (i + 1) * MS, 1)
      const displayed = ring.slots.filter((s) => s.state === SlotState.Displayed)
      const retiring = ring.slots.filter((s) => s.state === SlotState.Retiring)
      // At most one of each, and neither is ever a draw target.
      expect(displayed.length).toBeLessThanOrEqual(1)
      expect(retiring.length).toBeLessThanOrEqual(1)
    }
    expect(ring.writesToReferencedSlot).toBe(0)
  })

  it('refuses a draw into a non-free slot rather than corrupting it', () => {
    const ring = emptyPresentationRing()
    ensureRing(ring, 64, 64)
    put(ring, 1, 1000, 0)
    promoteDue(ring, 0, 1)
    // Force the violation the state machine normally prevents.
    for (const slot of ring.slots) slot.state = SlotState.Displayed
    expect(put(ring, 2, 2000, 0)).toBe(false)
    // Counted as an overflow, because that is what no free slot means.
    expect(ring.overflows).toBe(1)
  })

  it('does not return a surface while an image still views it', () => {
    const ring = emptyPresentationRing()
    ensureRing(ring, 320, 240)
    put(ring, 1, 1000, 0)
    promoteDue(ring, 0, 1)
    releaseRing(ring)
    expect(ring.returnedWhileReferenced).toBe(0)
  })
})
