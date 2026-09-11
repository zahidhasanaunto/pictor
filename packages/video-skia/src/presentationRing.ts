import { readSlotMarker, type SlotMarker } from './markerProbe'
import { Skia, type SkImage, type SkSurface } from '@shopify/react-native-skia'

/**
 * A frame's whole life, from acquisition to the slot being reusable.
 *
 * ## Why a ring rather than two surfaces
 *
 * Two were measured and were not enough: 609 and 622 of about 1025 acquired
 * frames were replaced before they were ever shown, because the schedule's lead
 * is about 34 ms while the source's frame interval is 33 ms. A second frame
 * always arrives before the first is due, so a single waiting slot is always
 * occupied when the next one lands.
 *
 * Four slots, including the displayed one, is the cap — one displayed, one
 * retiring while the GPU may still be reading it, and two waiting. That covers
 * a lead of one frame interval with a spare. It is a ceiling, not a target: if
 * four overflow, the arrival and due sequence says why, and the answer is not
 * automatically a fifth.
 *
 * ## Retirement without a fence
 *
 * Nothing here can ask the GPU whether it has finished reading a slot. What it
 * can do is refuse to reuse the slot that was displayed most recently: a frame
 * submitted on the previous tick may still be in flight, and overwriting it is
 * how a half-drawn picture appears. So a displaced slot spends one promotion in
 * `Retiring` before it is free. That is an approximation and it is deliberately
 * a conservative one — it costs a slot, never a frame.
 *
 * @experimental
 */

/** @experimental */
export const SlotState = {
  Free: 0,
  /** Copied, waiting for its due time. */
  Queued: 1,
  /** What composition is consuming. */
  Displayed: 2,
  /** Displaced, and possibly still being read by the GPU. */
  Retiring: 3,
} as const

/** @experimental */
export type SlotStateValue = (typeof SlotState)[keyof typeof SlotState]

/** Why a frame never reached the screen. @experimental */
export const DropReason = {
  /** No free slot. The arrival was refused; the queue kept its order. */
  Overflow: 'overflow',
  /** A seek or a new epoch invalidated it while it waited. */
  Epoch: 'epoch',
  /** A resize threw away the surfaces it lived in. */
  Resize: 'resize',
  /** Its due time passed while a later frame was already promoted. */
  Late: 'late',
} as const

/** @experimental */
export type DropReasonValue = (typeof DropReason)[keyof typeof DropReason]

/** One slot, carrying the frame's identity through every stage. @experimental */
export interface RingSlot {
  surface: SkSurface | null
  image: SkImage | null
  state: SlotStateValue
  frameId: number
  epoch: number
  ptsUs: number
  /** How long this frame is the correct picture, in project time. */
  intervalUs: number
  dueNs: number
  /**
   * What the texture reported holding when this frame was acquired.
   *
   * Carried through to submission so a wrong picture can be separated into a
   * wrong acquisition and a wrong promotion. Without it the two are the same
   * number arriving late.
   */
  texturePtsUs: number
  /**
   * The frame index read out of this slot's pixels when it was copied in.
   *
   * The identity that does not depend on a timestamp. Read again at submission
   * and compared: the two must agree, because a wrapped texture aliases storage
   * the ring is free to redraw, and a disagreement is that storage changing
   * under a picture composition still holds.
   */
  acquiredMarker: number
  acquiredMarkerFailure: string
  /** Rendering error against the frame this slot's own band names. */
  acquiredLevelDelta: number
  acquiredBarDelta: number
  acquiredNs: number
  copiedNs: number
  promotedNs: number
  submittedNs: number
}

/** @experimental */
export interface PresentationRing {
  slots: RingSlot[]
  width: number
  height: number
  /** Surfaces actually allocated, times their size. */
  surfaceBytes: number
  /** Snapshot images held alongside them. */
  imageBytes: number
  copies: number
  lastCopyNs: number
  /** The most slots occupied at once, so a cap can be judged rather than assumed. */
  peakOccupancy: number
  overflows: number
  droppedOverflow: number
  droppedEpoch: number
  droppedResize: number
  droppedLate: number
  promotions: number
  /**
   * Draws attempted into a slot that was not Free.
   *
   * Must stay zero. A wrapped texture is not a snapshot: it aliases the
   * surface's mutable storage, so redrawing a slot that composition is still
   * reading changes the picture on screen underneath it. The state machine
   * prevents it by construction and this counts any case where it did not.
   */
  writesToReferencedSlot: number
  /** Surfaces returned to the pool while an image still viewed them. */
  returnedWhileReferenced: number
  /**
   * Which GL context generation this ring's storage belongs to.
   *
   * Compared before every draw. A ring whose context has gone holds surfaces
   * that cannot be drawn on, and drawing into them anyway is undefined —
   * `ringContextValid` is the check, and `droppedContext` counts what it
   * refused.
   */
  contextEpoch: number
  droppedContext: number
  /**
   * GPU objects taken and given back.
   *
   * Counted on the ring rather than in module state: a worklet gets its own
   * copy of a module's variables, so a tally kept there would be invisible to
   * the gate that has to read it.
   */
  surfacesCreated: number
  surfacesDisposed: number
  imagesCreated: number
  imagesDisposed: number
  /** The frame currently displayed, or -1. */
  displayedFrameId: number
  displayedPtsUs: number
  displayedIntervalUs: number
  displayedTexturePtsUs: number
  /** The frame index read out of the displayed slot when it was acquired. */
  displayedMarker: number
  /**
   * When the displayed frame was acquired, when it was due, when it was
   * promoted.
   *
   * Carried to the submission record so one row holds the whole life of the
   * picture. Attributing a late frame from the submission instant alone cannot
   * say whether the time went before acquisition, between acquisition and its
   * due time, or between due and promotion — three different faults.
   */
  displayedAcquiredNs: number
  displayedDueNs: number
  displayedPromotedNs: number
  /** Which slot the displayed frame came from. */
  displayedSlot: number
  displayedSubmittedNs: number
  /** Rises whenever the displayed frame changes, so a consumer can react. */
  submissions: number
}

/**
 * The cap, including the displayed slot.
 *
 * Four at 1080x1920 RGBA8 is 33,177,600 bytes of surface. The snapshot images
 * are reported separately rather than folded in, because whether they alias
 * their surface is Skia's business and guessing at it would misreport the
 * total.
 *
 * @experimental
 */
export const RING_SLOTS = 4

/**
 * Surfaces kept for the life of the process, keyed by size.
 *
 * Measured with a three-layer probe on the same GL context: allocating four
 * offscreen surfaces, drawing into them 120 times and disposing all four grew
 * graphics memory by 36.2 MB every cycle — one ring's worth — with the handle
 * count returning to zero each time. `MakeOffscreen` followed by `dispose` does
 * not give the GPU storage back on this version, and no ordering of the
 * disposal changed that; two attempts made it much worse.
 *
 * So the ring stops allocating per mount. A fixed-size pool is what it always
 * was conceptually — four slots, reused — and this makes that true across
 * mounts as well as within one. The cost is bounded by construction: one set of
 * surfaces per size, for the process.
 *
 * Module state is per-runtime, which is correct here: the ring lives entirely
 * on the UI runtime and a pool on the JS side would be a different pool.
 *
 * The risk this accepts, stated: if the GL context is ever destroyed and
 * rebuilt, pooled surfaces belong to a context that is gone. Nothing in this
 * app does that today — the Skia context outlives every screen — and a spike is
 * where that assumption should be tested rather than assumed away.
 */
const surfacePool: { key: string; bytesEach: number; surfaces: SkSurface[] }[] = []

/**
 * Everything the pool owns, and the rules it owns it under.
 *
 * Held in one object because a worklet cannot assign a module-level binding —
 * doing so crashes with `Property '...' doesn't exist` — and because these
 * belong together.
 *
 * - **A byte budget, not a count.** Four surfaces per size is not a bound when
 *   the number of sizes is not bounded. Anything past the budget is disposed
 *   rather than kept.
 * - **Exclusive leases.** A leased surface is out of the pool entirely, so it
 *   cannot be handed to a second ring. The ring returns a surface only after
 *   disposing the image that viewed it; `returnedWhileReferenced` counts any
 *   that arrive with a reader still attached, and must stay zero.
 * - **Context identity.** Surfaces belong to the GL context they were made on.
 *   The host stamps a token when it installs a surface; a different token means
 *   a different context and everything pooled under the old one is disposed.
 *   "Nothing recreates it today" is an observation, not a lifecycle contract.
 */
const poolState = {
  contextToken: '',
  /*
    Bumped whenever the token changes.

    A token is a string the host chooses and a comparison is enough to detect a
    change, but a *lease* has to carry which context it was taken under, and it
    is handed back long after the change might have happened. A counter is what
    a ring can hold cheaply and hand back for comparison.

    Starts at zero, which is deliberately the value no valid lease carries: the
    pool refuses to lease at all until a context has been declared, so an
    undeclared host gets fresh allocations rather than surfaces from whatever
    context happened to be current last.
  */
  epoch: 0,
  budgetBytes: 48 * 1024 * 1024,
  bytes: 0,
  leased: 0,
  leasedBytes: 0,
  evicted: 0,
  invalidated: 0,
  returnedWhileReferenced: 0,
  returnedStale: 0,
}

/**
 * Declare which GL context the pool's surfaces belong to.
 *
 * A changed token disposes everything pooled under the old one. Called by the
 * host when it installs a presentation surface.
 *
 * @experimental
 */
export function setPoolContext(token: string): void {
  'worklet'
  if (poolState.contextToken === token) return
  poolState.epoch += 1
  for (let i = 0; i < surfacePool.length; i += 1) {
    for (const surface of surfacePool[i]!.surfaces) surface.dispose()
    poolState.invalidated += surfacePool[i]!.surfaces.length
  }
  surfacePool.length = 0
  poolState.bytes = 0
  poolState.contextToken = token
}

/*
  Declared above `poolStatus`, which calls it.

  A worklet captures its callee when it is defined and function hoisting does
  not follow. `poolStatus` sat above this and had never been called from the UI
  runtime; the first frame callback that did took the whole process down with
  `CppException: undefined is not a function`.
*/
/** Surfaces held by the pool, so a gate can see the bound rather than infer it. @experimental */
export function pooledSurfaceCount(): number {
  'worklet'
  let total = 0
  for (let i = 0; i < surfacePool.length; i += 1) total += surfacePool[i]!.surfaces.length
  return total
}

/** What the pool holds and how it is bounded. @experimental */
export function poolStatus(): {
  /**
   * Bytes of surface the pool is *holding*, not GPU residency.
   *
   * The budget bounds handles. What the GPU has actually reclaimed after a
   * `dispose` is a separate question and an unresolved one, so these are
   * reported apart from any graphics-memory reading rather than presented as
   * the same number.
   */
  idlePooledBytes: number
  leasedBytes: number
  budgetBytes: number
  surfaces: number
  leased: number
  evicted: number
  invalidated: number
  returnedWhileReferenced: number
  contextToken: string
  /** Which context generation the pool is currently leasing under. */
  epoch: number
  /** Surfaces refused because they came back from a dead context. */
  returnedStale: number
} {
  'worklet'
  return {
    epoch: poolState.epoch,
    returnedStale: poolState.returnedStale,
    idlePooledBytes: poolState.bytes,
    leasedBytes: poolState.leasedBytes,
    budgetBytes: poolState.budgetBytes,
    surfaces: pooledSurfaceCount(),
    leased: poolState.leased,
    evicted: poolState.evicted,
    invalidated: poolState.invalidated,
    returnedWhileReferenced: poolState.returnedWhileReferenced,
    contextToken: poolState.contextToken,
  }
}

/** Which context generation a lease taken now would belong to. @experimental */
export function poolEpoch(): number {
  'worklet'
  return poolState.epoch
}

/** Lease surfaces from the pool, or null. Exported for the retention probe. @experimental */
export function leaseSurfaces(width: number, height: number, count: number): SkSurface[] | null {
  'worklet'
  if (poolState.contextToken === '') return null
  const key = `${width}x${height}`
  for (let i = 0; i < surfacePool.length; i += 1) {
    if (surfacePool[i]!.key === key && surfacePool[i]!.surfaces.length >= count) {
      return surfacePool[i]!.surfaces.splice(0, count)
    }
  }
  return null
}

/**
 * Give leased surfaces back, under the context they were leased from.
 *
 * A lease that outlived its context is disposed rather than pooled. This is the
 * half of the contract that could not be enforced by comparing tokens at lease
 * time: the change happens while the lease is out, and the surface comes back
 * belonging to a context that no longer exists.
 *
 * @experimental
 */
export function returnSurfaces(
  width: number,
  height: number,
  surfaces: SkSurface[],
  epoch: number,
): void {
  'worklet'
  returnToPool(width, height, surfaces, epoch)
}

function takeFromPool(width: number, height: number): SkSurface[] | null {
  'worklet'
  /*
    No declared context, no pooling.

    Reusing a surface across an undeclared context boundary is the failure this
    contract exists to prevent, and "the host has not told us" is not evidence
    that no boundary was crossed. Refusing costs an allocation; guessing costs a
    surface drawn on a context that no longer exists.
  */
  if (poolState.contextToken === '') return null
  const key = `${width}x${height}`
  for (let i = 0; i < surfacePool.length; i += 1) {
    if (surfacePool[i]!.key === key && surfacePool[i]!.surfaces.length >= RING_SLOTS) {
      const taken = surfacePool[i]!.surfaces.splice(0, RING_SLOTS)
      // Out of the pool entirely, so nothing else can be handed the same
      // surface while this ring is drawing into it.
      poolState.bytes -= taken.length * surfacePool[i]!.bytesEach
      poolState.leased += taken.length
      poolState.leasedBytes += taken.length * surfacePool[i]!.bytesEach
      return taken
    }
  }
  return null
}

function returnToPool(
  width: number,
  height: number,
  surfaces: SkSurface[],
  epoch: number,
): void {
  'worklet'
  if (surfaces.length === 0) return
  const bytesEach = width * height * 4
  if (epoch !== poolState.epoch || poolState.contextToken === '') {
    // Back from a context that is gone. Dispose, and say so rather than
    // quietly pooling it for the next ring to draw into.
    for (const surface of surfaces) surface.dispose()
    poolState.returnedStale += surfaces.length
    poolState.leased -= surfaces.length
    poolState.leasedBytes -= surfaces.length * bytesEach
    return
  }
  const key = `${width}x${height}`
  poolState.leased -= surfaces.length
  poolState.leasedBytes -= surfaces.length * bytesEach
  let bucket: { key: string; bytesEach: number; surfaces: SkSurface[] } | null = null
  for (let i = 0; i < surfacePool.length; i += 1) {
    if (surfacePool[i]!.key === key) bucket = surfacePool[i]!
  }
  if (bucket === null) {
    bucket = { key, bytesEach, surfaces: [] }
    surfacePool.push(bucket)
  }
  for (const surface of surfaces) {
    /*
      The budget is the bound, and it is in bytes.

      Keeping four per size bounds nothing when the sizes are not bounded: a
      document resized a dozen times would hold a dozen rings. Anything past
      the budget is disposed on the way in.
    */
    if (poolState.bytes + bytesEach > poolState.budgetBytes) {
      surface.dispose()
      poolState.evicted += 1
      continue
    }
    bucket.surfaces.push(surface)
    poolState.bytes += bytesEach
  }
}


/**
 * Live surfaces and images. Zero once the ring has been released. @experimental
 */
export function liveRingResources(ring: PresentationRing): {
  surfaces: number
  images: number
} {
  'worklet'
  return {
    surfaces: ring.surfacesCreated - ring.surfacesDisposed,
    images: ring.imagesCreated - ring.imagesDisposed,
  }
}

/**
 * Give one slot's GPU objects back, on the thread that owns them.
 *
 * The image first: it may be a view onto the surface, and disposing the surface
 * underneath it would leave a handle to freed storage.
 */
function disposeSlot(ring: PresentationRing, slot: RingSlot): void {
  'worklet'
  if (slot.image !== null) {
    slot.image.dispose()
    ring.imagesDisposed += 1
    slot.image = null
  }
  if (slot.surface !== null) {
    slot.surface.dispose()
    ring.surfacesDisposed += 1
    slot.surface = null
  }
}

function emptySlot(): RingSlot {
  'worklet'
  return {
    surface: null,
    image: null,
    state: SlotState.Free,
    frameId: -1,
    epoch: -1,
    ptsUs: -1,
    intervalUs: 0,
    dueNs: 0,
    texturePtsUs: -1,
    acquiredMarker: -1,
    acquiredMarkerFailure: 'unread',
    acquiredLevelDelta: -1,
    acquiredBarDelta: -1,
    acquiredNs: 0,
    copiedNs: 0,
    promotedNs: 0,
    submittedNs: 0,
  }
}

/** @experimental */
export function emptyPresentationRing(): PresentationRing {
  'worklet'
  const slots: RingSlot[] = []
  for (let i = 0; i < RING_SLOTS; i += 1) slots.push(emptySlot())
  return {
    slots,
    width: 0,
    height: 0,
    surfaceBytes: 0,
    imageBytes: 0,
    copies: 0,
    lastCopyNs: 0,
    peakOccupancy: 0,
    overflows: 0,
    droppedOverflow: 0,
    droppedEpoch: 0,
    droppedResize: 0,
    droppedLate: 0,
    droppedContext: 0,
    contextEpoch: 0,
    promotions: 0,
    writesToReferencedSlot: 0,
    returnedWhileReferenced: 0,
    surfacesCreated: 0,
    surfacesDisposed: 0,
    imagesCreated: 0,
    imagesDisposed: 0,
    displayedFrameId: -1,
    displayedPtsUs: -1,
    displayedIntervalUs: 0,
    displayedTexturePtsUs: -1,
    displayedMarker: -1,
    displayedAcquiredNs: 0,
    displayedDueNs: 0,
    displayedPromotedNs: 0,
    displayedSlot: -1,
    displayedSubmittedNs: 0,
    submissions: 0,
  }
}

/**
 * Give each slot one image over its own surface texture, once.
 *
 * Made here rather than per frame: this is the whole of the snapshot growth,
 * and four of these replace a hundred and twenty.
 */
function bindSlotImages(ring: PresentationRing, width: number, height: number): void {
  'worklet'
  for (let i = 0; i < ring.slots.length; i += 1) {
    const slot = ring.slots[i]!
    if (slot.surface === null || slot.image !== null) continue
    slot.image = Skia.Image.MakeImageFromNativeTextureUnstable(
      slot.surface.getNativeTextureUnstable(),
      width,
      height,
      false,
    )
    ring.imagesCreated += 1
  }
}

/**
 * Allocate every slot for this size, once.
 *
 * A resize is a reallocation: Skia surfaces are fixed size, and reusing one at
 * the wrong size would letterbox silently. Queued frames die with their
 * surfaces and are counted as such.
 *
 * @experimental
 */
export function ensureRing(ring: PresentationRing, width: number, height: number): boolean {
  'worklet'
  if (ring.width === width && ring.height === height && ring.slots[0]!.surface !== null) {
    return true
  }
  if (ring.slots[0]!.surface !== null) {
    for (let i = 0; i < ring.slots.length; i += 1) {
      if (ring.slots[i]!.state === SlotState.Queued) ring.droppedResize += 1
      // A resize gives the old storage back before taking new storage, so a
      // sequence of resizes cannot stack rings.
      disposeSlot(ring, ring.slots[i]!)
    }
  }
  // Stamped at allocation, whether the storage came from the pool or fresh:
  // both belong to the context that is current now, and both have to be given
  // back under it.
  ring.contextEpoch = poolState.epoch
  const pooled = takeFromPool(width, height)
  if (pooled !== null) {
    for (let i = 0; i < ring.slots.length; i += 1) {
      ring.slots[i] = emptySlot()
      ring.slots[i]!.surface = pooled[i]!
      ring.surfacesCreated += 1
    }
    bindSlotImages(ring, width, height)
    ring.width = width
    ring.height = height
    ring.surfaceBytes = width * height * 4 * ring.slots.length
    ring.displayedFrameId = -1
    ring.displayedPtsUs = -1
    return true
  }
  for (let i = 0; i < ring.slots.length; i += 1) {
    const surface = Skia.Surface.MakeOffscreen(width, height)
    if (surface === null) {
      /*
        Partial allocation is not a ring.

        What was taken is given back explicitly rather than left to collection:
        a failure path that leaks is the one nobody exercises, and the caller
        falls back to the external texture either way.
      */
      for (let j = 0; j < ring.slots.length; j += 1) disposeSlot(ring, ring.slots[j]!)
      for (let j = 0; j < ring.slots.length; j += 1) ring.slots[j] = emptySlot()
      ring.surfaceBytes = 0
      ring.imageBytes = 0
      ring.width = 0
      ring.height = 0
      return false
    }
    ring.slots[i] = emptySlot()
    ring.slots[i]!.surface = surface
    ring.surfacesCreated += 1
  }
  bindSlotImages(ring, width, height)
  ring.width = width
  ring.height = height
  ring.surfaceBytes = width * height * 4 * ring.slots.length
  ring.imageBytes = 0
  ring.displayedFrameId = -1
  ring.displayedPtsUs = -1
  return true
}

/** How many slots are not free. @experimental */
/**
 * Whether this ring's storage still belongs to the live GL context.
 *
 * False after the host declares a different context. The ring must then be
 * released and rebuilt; nothing may be drawn into surfaces that outlived the
 * context they were made on.
 *
 * @experimental
 */
export function ringContextValid(ring: PresentationRing): boolean {
  'worklet'
  return ring.contextEpoch === poolState.epoch
}

/** @experimental */
export function occupancy(ring: PresentationRing): number {
  'worklet'
  let used = 0
  for (let i = 0; i < ring.slots.length; i += 1) {
    if (ring.slots[i]!.state !== SlotState.Free) used += 1
  }
  return used
}

/**
 * Copy an acquired frame into a free slot.
 *
 * Returns false when there was none. The arrival is refused rather than
 * evicting a queued frame — the queue has already been accepted in order, and
 * the newest arrival is the most future of the candidates, so dropping it costs
 * the least continuity. The refusal is counted; an overflow must never read as
 * successful cadence.
 *
 * @experimental
 */
export function acquireIntoRing(
  ring: PresentationRing,
  source: SkImage,
  frame: {
    frameId: number
    epoch: number
    ptsUs: number
    intervalUs: number
    dueNs: number
    texturePtsUs: number
    acquiredNs: number
  },
  /**
   * Read this slot's pixels back and record which frame they hold.
   *
   * Off by default and passed rather than stored: module state on the UI
   * runtime is not the module state the JS runtime writes, so a flag set from
   * JS would silently never arrive. It also stalls — see `readSlotMarker` — so
   * no timing result may be taken from a run with it on.
   */
  readMarker = false,
  /** The source's frame count, so parity has something to compare against. */
  sourceFrames = 0,
): boolean {
  'worklet'
  /*
    Refused outright when the context is gone.

    The surfaces are still non-null and the state machine would happily accept
    the frame; what it would draw into is storage belonging to a context that no
    longer exists. Counted separately from every other refusal, because this one
    means the ring needs rebuilding rather than that it was busy.
  */
  if (!ringContextValid(ring)) {
    ring.droppedContext += 1
    return false
  }
  let free = -1
  for (let i = 0; i < ring.slots.length; i += 1) {
    if (ring.slots[i]!.state === SlotState.Free && ring.slots[i]!.surface !== null) {
      free = i
      break
    }
  }
  if (free < 0) {
    ring.overflows += 1
    ring.droppedOverflow += 1
    return false
  }
  const slot = ring.slots[free]!
  const surface = slot.surface
  if (surface === null) return false
  /*
    Belt and braces on the aliasing rule.

    The search above only considers Free slots, so this cannot fire — which is
    the point of checking it. A wrapped texture aliases mutable storage, and the
    failure it would cause is the picture changing underneath composition, which
    looks like a decode fault rather than a lifecycle one.
  */
  if (slot.state !== SlotState.Free) {
    ring.writesToReferencedSlot += 1
    return false
  }
  /*
    Drawn, and nothing else. The slot's image already views this texture.

    No snapshot is taken. `JsiSkSurface::makeImageSnapshot` calls
    `surface->makeImageSnapshot()` unconditionally and then swaps the resulting
    `sk_sp<SkImage>` into whatever wrapper was passed in, so the reuse argument
    reuses the JavaScript object and nothing underneath it — which is why
    `snapshotsReplaced` sat at zero while memory climbed. A live snapshot then
    makes the next draw a Ganesh copy-on-write, giving the surface fresh backing
    and leaving the old texture to the resource cache.

    Measured with four matched pooled layers, five cycles each: drawing alone
    was flat, drawing plus snapshots grew 31 MB a cycle, publishing them added
    about 2 MB more, and wrapping the surface's own texture once per slot was
    flat again — 105,452 KB against 105,664 for draw-only.

    Safe because a slot is only drawn into while Free. Displayed and Retiring
    slots are never written, so the picture on screen cannot change underneath
    composition.
  */
  const started = performance.now()
  surface.getCanvas().drawImage(source, 0, 0)
  surface.flush()
  ring.copies += 1
  ring.lastCopyNs = Math.round((performance.now() - started) * 1e6)
  slot.state = SlotState.Queued
  slot.frameId = frame.frameId
  slot.epoch = frame.epoch
  slot.ptsUs = frame.ptsUs
  slot.intervalUs = frame.intervalUs
  slot.dueNs = frame.dueNs
  slot.texturePtsUs = frame.texturePtsUs
  slot.acquiredNs = frame.acquiredNs
  slot.copiedNs = frame.acquiredNs
  /*
    Read after the flush, from the slot rather than from the source.

    The question is what landed in the storage composition will read, not what
    the decoder handed over: a copy that dropped or reordered a frame is
    invisible at the source and plain here.
  */
  const marker = readSlotMarker(slot.image, ring.width, ring.height, readMarker, sourceFrames)
  slot.acquiredMarker = marker.index
  slot.acquiredMarkerFailure = marker.failure
  slot.acquiredLevelDelta = marker.levelDelta
  slot.acquiredBarDelta = marker.barDelta
  const used = occupancy(ring)
  if (used > ring.peakOccupancy) ring.peakOccupancy = used
  return true
}

/**
 * Promote the newest due frame that is not behind the displayed one.
 *
 * By project timestamp rather than by arrival, because a queue that promoted
 * out of order would show the picture running backwards at a seam. Anything
 * older than the promoted frame is dropped as late rather than shown after it.
 *
 * This selects from what the ring holds. It is not a guarantee that the frame
 * the export rule names is the one shown — that frame is often never acquired
 * during accelerated playback, which is the preview contract's business and not
 * this function's. @see checkCadence
 *
 * @experimental
 */
export function promoteDue(ring: PresentationRing, nowNs: number, epoch: number): boolean {
  'worklet'
  let best = -1
  for (let i = 0; i < ring.slots.length; i += 1) {
    const slot = ring.slots[i]!
    if (slot.state !== SlotState.Queued) continue
    if (slot.epoch !== epoch) {
      // A seek happened while it waited. It describes a position nobody is at.
      slot.state = SlotState.Free
      ring.droppedEpoch += 1
      continue
    }
    /*
      Never behind what is already on screen.

      Promoting the earliest queued frame without this shows the picture running
      backwards: a frame older than the displayed one arrives, wins on
      timestamp, and the preview jumps back. It can never be shown in order, so
      it is dropped as late.
    */
    if (ring.displayedPtsUs >= 0 && slot.ptsUs <= ring.displayedPtsUs) {
      slot.state = SlotState.Free
      ring.droppedLate += 1
      continue
    }
    if (slot.dueNs > 0 && nowNs < slot.dueNs) continue
    /*
      The newest frame that is due and not behind what is displayed, among the
      frames the ring is holding.

      That is the whole policy, and it is deliberately weaker than the export
      rule. `resampleClip` names an exact source frame for each instant; this
      chooses the best of what arrived. When the named frame was never acquired
      the two disagree and nothing here can close the gap — measured, that is
      the usual case above 1x: 31 to 37 of about 90 instants at 2x wanted a
      frame no slot ever held, against 0 to 1 the ring genuinely mis-chose.

      Newest rather than oldest because when several are due the later one is
      the closer picture, and showing an earlier one is stale by definition. It
      was changed on the theory that it explained the 2x clip and it did not:
      30 wrong instants before, 29 and 31 after.
    */
    if (best < 0 || slot.ptsUs > ring.slots[best]!.ptsUs) best = i
  }
  if (best < 0) return false

  // Anything still queued and older than the winner has been superseded: the
  // rule chose the later frame for this instant, so these can never be shown in
  // order and are late rather than pending.
  for (let i = 0; i < ring.slots.length; i += 1) {
    const slot = ring.slots[i]!
    if (i === best || slot.state !== SlotState.Queued) continue
    if (slot.ptsUs < ring.slots[best]!.ptsUs) {
      slot.state = SlotState.Free
      ring.droppedLate += 1
    }
  }

  for (let i = 0; i < ring.slots.length; i += 1) {
    const slot = ring.slots[i]!
    // Last tick's displaced frame: the GPU has had a full tick with it and the
    // slot can be reused now.
    if (slot.state === SlotState.Retiring) slot.state = SlotState.Free
  }
  for (let i = 0; i < ring.slots.length; i += 1) {
    const slot = ring.slots[i]!
    // The outgoing picture may still be in flight; it retires, it does not free.
    if (slot.state === SlotState.Displayed) slot.state = SlotState.Retiring
  }

  const winner = ring.slots[best]!
  winner.state = SlotState.Displayed
  winner.promotedNs = nowNs
  winner.submittedNs = nowNs
  ring.promotions += 1
  ring.submissions += 1
  ring.displayedFrameId = winner.frameId
  ring.displayedPtsUs = winner.ptsUs
  ring.displayedIntervalUs = winner.intervalUs
  ring.displayedTexturePtsUs = winner.texturePtsUs
  ring.displayedMarker = winner.acquiredMarker
  ring.displayedAcquiredNs = winner.acquiredNs
  ring.displayedDueNs = winner.dueNs
  ring.displayedPromotedNs = winner.promotedNs
  ring.displayedSlot = best
  ring.displayedSubmittedNs = nowNs
  return true
}

/** The image composition should draw, or null. @experimental */
export function displayedImage(ring: PresentationRing): SkImage | null {
  'worklet'
  for (let i = 0; i < ring.slots.length; i += 1) {
    if (ring.slots[i]!.state === SlotState.Displayed) return ring.slots[i]!.image
  }
  return null
}

/**
 * What the picture handed to composition actually contains.
 *
 * Read from `displayedImage`'s own storage at the moment it is submitted, not
 * from the slot's bookkeeping, so it is independent of the association being
 * tested. Compared against the slot's acquisition reading it also proves the
 * aliasing invariant in pixels: the same storage must still hold the same frame.
 *
 * Declared below `displayedImage` deliberately. A worklet captures its callee
 * when it is defined and function hoisting does not follow, which is how this
 * file crashed with `undefined is not a function` once already.
 *
 * @experimental
 */
export function readSubmittedMarker(
  ring: PresentationRing,
  enabled: boolean,
  sourceFrames = 0,
): SlotMarker {
  'worklet'
  return readSlotMarker(displayedImage(ring), ring.width, ring.height, enabled, sourceFrames)
}

/**
 * Drop every queued frame belonging to an older epoch.
 *
 * A seek or a superseded composition invalidates what is waiting, and leaving
 * it would show the previous position for a frame or two after the new one
 * arrived. The displayed slot is left alone: it is what is on screen, and
 * blanking it would be a worse answer than a stale picture for one tick.
 *
 * @experimental
 */
export function invalidateQueued(ring: PresentationRing, epoch: number): number {
  'worklet'
  let dropped = 0
  for (let i = 0; i < ring.slots.length; i += 1) {
    const slot = ring.slots[i]!
    if (slot.state === SlotState.Queued && slot.epoch !== epoch) {
      slot.state = SlotState.Free
      ring.droppedEpoch += 1
      dropped += 1
    }
  }
  return dropped
}

/**
 * Release every surface and image the ring owns.
 *
 * Called on unmount and on supersession. Slots are emptied rather than marked,
 * so a ring that is reused after this reallocates rather than drawing into
 * storage it no longer owns.
 *
 * @experimental
 */
export function releaseRing(ring: PresentationRing): number {
  'worklet'
  const released = ring.surfaceBytes
  /*
    Snapshots disposed; surfaces returned to the pool.

    The surfaces are deliberately *not* disposed. Measured, disposing them does
    not give the GPU storage back — 36.2 MB a cycle with the handle count
    returning to zero every time — so they are kept and reused, which is the
    only thing that bounds them. The snapshots are disposed because they are
    cheap to remake and holding one pins the surface it views.
  */
  const surfaces: SkSurface[] = []
  for (let i = 0; i < ring.slots.length; i += 1) {
    const slot = ring.slots[i]!
    if (slot.image !== null) {
      slot.image.dispose()
      ring.imagesDisposed += 1
      slot.image = null
    }
    if (slot.surface !== null) {
      // The image was disposed a few lines above; a surface leaving with a
      // reader still attached would be handed to another ring to draw into.
      if (slot.image !== null) ring.returnedWhileReferenced += 1
      surfaces.push(slot.surface)
      slot.surface = null
      // Given back by the ring. The pool holds them now, and `pooledSurfaceCount`
      // is where that bound is reported — conflating the two would let a
      // growing pool hide inside a ring that looks empty.
      ring.surfacesDisposed += 1
    }
  }
  returnToPool(ring.width, ring.height, surfaces, ring.contextEpoch)
  for (let i = 0; i < ring.slots.length; i += 1) ring.slots[i] = emptySlot()
  ring.width = 0
  ring.height = 0
  ring.surfaceBytes = 0
  ring.imageBytes = 0
  ring.displayedFrameId = -1
  ring.displayedPtsUs = -1
  return released
}
