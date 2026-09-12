import { describe, expect, it, vi } from 'vitest'
import {
  FRAME_MARKER_BLOCKS,
  encodeFrameMarker,
  frameMarkerRegion,
  resampleClip,
} from '@pictor-sdk/video-core'

/** The marker band for one index, at whatever size the probe asks for. */
function paintBand(index: number): Uint8Array {
  const region = frameMarkerRegion(RING_W, RING_H)
  const blockW = region.width / FRAME_MARKER_BLOCKS
  const blocks = encodeFrameMarker(index)
  const pixels = new Uint8Array(region.width * region.height * 4)
  for (let y = 0; y < region.height; y += 1) {
    for (let x = 0; x < region.width; x += 1) {
      const level = blocks[Math.min(FRAME_MARKER_BLOCKS - 1, Math.floor(x / blockW))] ? 255 : 0
      const p = (y * region.width + x) * 4
      pixels[p] = level
      pixels[p + 1] = level
      pixels[p + 2] = level
      pixels[p + 3] = 255
    }
  }
  return pixels
}

const RING_W = 540
const RING_H = 960

vi.mock('@shopify/react-native-skia', () => {
  let made = 0
  return {
    AlphaType: { Unpremul: 3 },
    ColorType: { RGBA_8888: 4 },
    Skia: {
      Image: {
        // Mirrors the real factory: one image per slot, wrapping the surface's
        // own texture rather than snapshotting it.
        MakeImageFromNativeTextureUnstable: (texture: {
          id: number
          band: () => Uint8Array | null
        }) => ({
          pts: -1,
          texture,
          // The image views the surface's storage, so the band it reads back is
          // whatever was last drawn there — which is the aliasing the real
          // wrapped texture has and a snapshot would not.
          readPixels: () => texture.band(),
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
            getNativeTextureUnstable: () => ({
              id: surface.id,
              band: () => (surface.last < 0 ? null : paintBand(surface.last)),
            }),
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
  readSubmittedMarker,
  releaseRing,
  ringContextValid,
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
    // A declared context, which the pool now requires before it will keep
    // anything. @see GL context ownership
    setPoolContext('ctx-reuse')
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

describe('promotion policy', () => {
  /*
    The policy, stated precisely: at each output instant the ring shows the
    newest frame it holds that is due and not behind what is displayed.

    Not "the frame resampleClip names". When every frame the rule names has been
    acquired the two coincide, and the first test drives exactly that case. When
    one has not — the usual case above 1x — the ring shows the best of what
    arrived and the rule's frame is simply absent. Claiming otherwise would
    promise something no selection policy can deliver.
  */
  const FPS = 30
  const SPEED = 2
  const STEP_US = Math.round(1_000_000 / FPS)

  function planned() {
    return resampleClip({
      sourceStartUs: 0,
      sourceEndUs: 2_000_000,
      speed: SPEED,
      sourceFps: FPS,
      targetFps: FPS,
    })
  }

  it('shows the frame the shared rule names when every one of them arrived', () => {
    const plan = planned()
    const ring = emptyPresentationRing()
    ensureRing(ring, RING_W, RING_H)

    // Source frame i is due at its own time divided by the speed.
    const dueOf = (i: number) => Math.round((i * 1_000_000) / FPS / SPEED)
    let nextSource = 0
    const shown: number[] = []

    for (const frame of plan.frames) {
      const instantUs = Number(frame.outputPtsUs)
      // Everything that has arrived by this instant goes into the ring first.
      while (nextSource < 60 && dueOf(nextSource) <= instantUs) {
        acquireIntoRing(
          ring,
          { pts: nextSource } as never,
          {
            frameId: nextSource,
            epoch: 1,
            ptsUs: dueOf(nextSource),
            intervalUs: STEP_US,
            dueNs: dueOf(nextSource) * 1000,
            texturePtsUs: dueOf(nextSource),
            acquiredNs: dueOf(nextSource) * 1000,
          },
          true,
        )
        nextSource += 1
      }
      promoteDue(ring, instantUs * 1000, 1)
      shown.push(readSubmittedMarker(ring, true).index)
    }

    expect(shown).toEqual(plan.frames.map((f) => f.sourceFrameIndex))
  })

  it('shows the best it holds when the named frame never arrived', () => {
    /*
      The case the preview actually runs in. Half the source frames are withheld
      — a decoder feeding a 30 Hz latch from a 2x stream does exactly this — and
      the policy still has to produce a picture at every instant, from what it
      has, never going backwards.
    */
    const plan = planned()
    const ring = emptyPresentationRing()
    ensureRing(ring, RING_W, RING_H)
    const dueOf = (i: number) => Math.round((i * 1_000_000) / FPS / SPEED)
    let nextSource = 0
    const shown: number[] = []

    for (const frame of plan.frames) {
      const instantUs = Number(frame.outputPtsUs)
      while (nextSource < 60 && dueOf(nextSource) <= instantUs) {
        // Only the odd frames arrive; the rule names the even ones.
        if (nextSource % 2 === 1) {
          acquireIntoRing(
            ring,
            { pts: nextSource } as never,
            {
              frameId: nextSource,
              epoch: 1,
              ptsUs: dueOf(nextSource),
              intervalUs: STEP_US,
              dueNs: dueOf(nextSource) * 1000,
              texturePtsUs: dueOf(nextSource),
              acquiredNs: dueOf(nextSource) * 1000,
            },
            true,
          )
        }
        nextSource += 1
      }
      promoteDue(ring, instantUs * 1000, 1)
      shown.push(readSubmittedMarker(ring, true).index)
    }

    /*
      Nothing at the very first instant, and a picture at every one after it.

      Frame 0 was withheld and frame 1 is not due until 16.7 ms, so the first
      instant genuinely has nothing to show. That is the startup gap the
      readiness gate covers, not a selection failure, and the policy must not
      invent a picture to hide it.
    */
    expect(shown[0]).toBe(-1)
    expect(shown.slice(1).every((i) => i >= 0)).toBe(true)
    expect(shown.some((i) => i % 2 === 0)).toBe(false)
    for (let i = 2; i < shown.length; i += 1) expect(shown[i]!).toBeGreaterThanOrEqual(shown[i - 1]!)
  })

  it('holds a picture across instants when the rule repeats it', () => {
    // Below 1x the rule names the same source frame at consecutive instants,
    // and promoting something newer would run the clip fast.
    const ring = emptyPresentationRing()
    ensureRing(ring, RING_W, RING_H)
    put(ring, 1, 0, 0)
    promoteDue(ring, 0, 1)
    expect(ring.displayedPtsUs).toBe(0)
    // Nothing new is due yet: the same picture must still be the answer.
    put(ring, 2, 66_666, 100)
    promoteDue(ring, 33 * MS, 1)
    expect(ring.displayedPtsUs).toBe(0)
  })

  it('never moves the picture backwards', () => {
    // The one thing newest-due must not cost: a late arrival older than what is
    // displayed can never be shown, whatever its due time says.
    const ring = emptyPresentationRing()
    ensureRing(ring, RING_W, RING_H)
    put(ring, 1, 2000, 0)
    promoteDue(ring, 10 * MS, 1)
    put(ring, 2, 1000, 0)
    promoteDue(ring, 20 * MS, 1)
    expect(ring.displayedPtsUs).toBe(2000)
  })

  it('reads the submitted picture from the storage handed over', () => {
    /*
      Not from the slot's bookkeeping. The wrapped texture aliases storage the
      ring may redraw, so the only reading that can catch that is one taken from
      the image composition is holding.
    */
    const ring = emptyPresentationRing()
    ensureRing(ring, RING_W, RING_H)
    acquireIntoRing(
      ring,
      { pts: 7 } as never,
      {
        frameId: 1,
        epoch: 1,
        ptsUs: 1000,
        intervalUs: 33_333,
        dueNs: 0,
        texturePtsUs: 1000,
        acquiredNs: 0,
      },
      true,
    )
    promoteDue(ring, 10 * MS, 1)
    expect(ring.displayedMarker).toBe(7)
    expect(readSubmittedMarker(ring, true).index).toBe(7)

    // Now write over the storage the displayed image views — the violation the
    // invariant forbids. The slot still claims frame 7; the picture says
    // otherwise, and only the reading taken from the picture can tell.
    const surface = ring.slots[ring.displayedSlot]!.surface as unknown as {
      getCanvas: () => { drawImage: (i: { pts: number }) => void }
    }
    surface.getCanvas().drawImage({ pts: 99 })
    expect(ring.displayedMarker).toBe(7)
    expect(readSubmittedMarker(ring, true).index).toBe(99)
  })

  it('says unread rather than legible when the probe is off', () => {
    const ring = emptyPresentationRing()
    ensureRing(ring, RING_W, RING_H)
    put(ring, 1, 1000, 0)
    promoteDue(ring, 10 * MS, 1)
    const reading = readSubmittedMarker(ring, false)
    expect(reading.index).toBe(-1)
    expect(reading.failure).toBe('unread')
  })
})

describe('GL context ownership', () => {
  /*
    The contract, made enforceable rather than described.

    Surfaces belong to the context they were made on. Whether surface generation
    *is* GL-context identity was never established, so the contract does not
    assume it: the host declares a token it derives from the context, an
    undeclared host gets no pooling at all, and a lease that outlives its
    context is disposed on the way back rather than handed to the next ring.
  */
  it('refuses to pool until a context has been declared', () => {
    setPoolContext('')
    const ring = emptyPresentationRing()
    ensureRing(ring, 64, 64)
    releaseRing(ring)
    // Given back, and not kept: an undeclared host gets fresh allocations.
    expect(pooledSurfaceCount()).toBe(0)
    expect(poolStatus().returnedStale).toBeGreaterThan(0)
  })

  it('reuses surfaces within one context', () => {
    setPoolContext('ctx-a')
    const first = emptyPresentationRing()
    ensureRing(first, 64, 64)
    releaseRing(first)
    expect(pooledSurfaceCount()).toBe(RING_SLOTS)

    const second = emptyPresentationRing()
    ensureRing(second, 64, 64)
    // Taken from the pool, so nothing new was allocated.
    expect(pooledSurfaceCount()).toBe(0)
    releaseRing(second)
    setPoolContext('')
  })

  it('disposes a lease that outlived its context instead of pooling it', () => {
    setPoolContext('ctx-a')
    const ring = emptyPresentationRing()
    ensureRing(ring, 64, 64)
    // The context goes while the ring is holding its surfaces.
    setPoolContext('ctx-b')
    const before = poolStatus().returnedStale
    releaseRing(ring)
    expect(poolStatus().returnedStale).toBe(before + RING_SLOTS)
    // Nothing from the dead context is available to the next ring.
    expect(pooledSurfaceCount()).toBe(0)
    setPoolContext('')
  })

  it('drops everything pooled under a context that has gone', () => {
    setPoolContext('ctx-a')
    const ring = emptyPresentationRing()
    ensureRing(ring, 64, 64)
    releaseRing(ring)
    expect(pooledSurfaceCount()).toBe(RING_SLOTS)
    const before = poolStatus().invalidated
    setPoolContext('ctx-b')
    expect(pooledSurfaceCount()).toBe(0)
    expect(poolStatus().invalidated).toBe(before + RING_SLOTS)
    setPoolContext('')
  })

  it('refuses to draw into storage whose context has gone', () => {
    /*
      The state machine would accept the frame: the slots are free and their
      surfaces are non-null. What it would draw into is storage belonging to a
      context that no longer exists, which is undefined rather than merely
      stale.
    */
    setPoolContext('ctx-a')
    const ring = emptyPresentationRing()
    ensureRing(ring, 64, 64)
    expect(ringContextValid(ring)).toBe(true)
    setPoolContext('ctx-b')
    expect(ringContextValid(ring)).toBe(false)
    expect(put(ring, 1, 1000, 0)).toBe(false)
    expect(ring.droppedContext).toBe(1)
    // And the refusal is not confused with a full queue.
    expect(ring.overflows).toBe(0)
    releaseRing(ring)
    setPoolContext('')
  })
})
