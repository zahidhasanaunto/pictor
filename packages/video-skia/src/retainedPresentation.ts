import { Skia, type SkImage, type SkSurface } from '@shopify/react-native-skia'

/**
 * Owned GPU storage that holds a frame until it is due to be shown.
 *
 * ## Why the external texture cannot do this
 *
 * There is one external OES texture and `updateTexImage` overwrites it. A
 * recorded `SkPicture` holds a *reference* to the image rather than its pixels,
 * so replaying it after an acquisition draws the new frame — the previous
 * picture is simply gone. Anything that wants to keep showing frame N while
 * frame N+1 sits in the texture has to own a copy.
 *
 * ## Why one copy is not enough
 *
 * Acquisition and presentation are decoupled in time. Deferring the
 * acquisition instead was measured and is worse: `markAvailable` coalesces the
 * metadata deque whenever something is already pending, so a frame held for its
 * due time has its record discarded by the next arrival and `updateTexImage`
 * takes the newer buffer anyway — the displayed cadence in a 1x clip went from
 * 33.3 ms to 66.7 ms, half the frame rate.
 *
 * So the acquisition happens immediately, which means the pixels must be taken
 * out of the OES texture immediately too — the next acquisition would destroy
 * them. That frame is not due yet, and the frame that *is* on screen must
 * survive until it is. Two surfaces, not one:
 *
 * - **front** — what composition is consuming right now.
 * - **back** — the acquired frame, waiting for its due time.
 *
 * They swap when the back frame becomes due. One surface would mean copying
 * into the texture being drawn from.
 *
 * **Allocation, stated rather than hidden:** two RGBA8 surfaces at the project
 * resolution. At 1080x1920 that is 8.29 MB each, 16.6 MB in total, allocated
 * once and reused. `makeImageSnapshot` is given an image to update in place, so
 * a frame costs one GPU blit and no allocation. There is no CPU readback and
 * nothing waits on the UI thread.
 *
 * @experimental
 */

/** @experimental */
export interface RetainedPresentation {
  /**
   * The image composition should consume.
   *
   * Stable between swaps: it keeps showing the frame that is meant to be on
   * screen, not whatever the OES texture last received.
   */
  image: SkImage | null
  /** Blits performed. One per acquired frame. */
  copies: number
  /** The most recent blit's duration, in nanoseconds. */
  lastCopyNs: number
  /** Bytes actually allocated for owned storage. */
  bytes: number
  /** Frames acquired and copied but replaced before they ever became due. */
  skippedBeforeDue: number
}

/**
 * Two surfaces and the images over them, created once.
 *
 * Deliberately a plain object rather than a class: it is built and read on the
 * UI runtime, where a prototype chain is one more thing to serialise.
 *
 * @experimental
 */
export interface RetainedSlots {
  front: SkSurface | null
  back: SkSurface | null
  frontImage: SkImage | null
  backImage: SkImage | null
  width: number
  height: number
  bytes: number
  copies: number
  lastCopyNs: number
  skippedBeforeDue: number
  /** The due time of the frame sitting in `back`, or 0 when it is empty. */
  backDueNs: number
  /** The project timestamp of the frame in `back`. */
  backPtsUs: number
}

/** @experimental */
export function emptyRetainedSlots(): RetainedSlots {
  'worklet'
  return {
    front: null,
    back: null,
    frontImage: null,
    backImage: null,
    width: 0,
    height: 0,
    bytes: 0,
    copies: 0,
    lastCopyNs: 0,
    skippedBeforeDue: 0,
    backDueNs: 0,
    backPtsUs: -1,
  }
}

/**
 * Allocate both surfaces, once, for this size.
 *
 * Returns false when Skia refuses — a GPU context that is not current, or a
 * size it will not honour. The caller keeps using the external texture
 * directly, which is the behaviour without any of this.
 *
 * @experimental
 */
export function ensureRetainedSlots(
  slots: RetainedSlots,
  width: number,
  height: number,
): boolean {
  'worklet'
  if (slots.front !== null && slots.width === width && slots.height === height) return true
  // A resize is a reallocation, not a resize: Skia surfaces are fixed size, and
  // reusing one at the wrong size would letterbox silently.
  slots.front = Skia.Surface.MakeOffscreen(width, height)
  slots.back = Skia.Surface.MakeOffscreen(width, height)
  slots.frontImage = null
  slots.backImage = null
  if (slots.front === null || slots.back === null) {
    slots.front = null
    slots.back = null
    slots.bytes = 0
    return false
  }
  slots.width = width
  slots.height = height
  // RGBA8, twice. Reported rather than estimated elsewhere.
  slots.bytes = width * height * 4 * 2
  return true
}

/**
 * Copy the freshly acquired frame into owned storage.
 *
 * Called at acquisition, not at its due time: the next acquisition overwrites
 * the external texture, so waiting would lose the frame entirely.
 *
 * @experimental
 */
export function retainAcquired(
  slots: RetainedSlots,
  source: SkImage,
  dueNs: number,
  ptsUs: number,
): void {
  'worklet'
  const back = slots.back
  if (back === null) return
  /*
    A frame still waiting its turn is being replaced before it was ever shown.

    Counted rather than hidden: it means the producer is delivering faster than
    the schedule wants them presented, which is a cadence question and not a
    synchronisation one.
  */
  if (slots.backDueNs > 0) slots.skippedBeforeDue += 1
  /*
    Timed with the runtime's own clock, not the frame timestamp.

    The frame time is the same value for everything in one tick, so timing a
    blit against it reports zero however long the blit took — which is the
    difference between measuring the GPU cost and asserting it.
  */
  const started = performance.now()
  const canvas = back.getCanvas()
  canvas.drawImage(source, 0, 0)
  // Submitted here, so the cost is inside the measurement rather than after it.
  back.flush()
  // Updated in place, so a frame costs a blit and no allocation.
  slots.backImage = back.makeImageSnapshot(undefined, slots.backImage ?? undefined)
  slots.copies += 1
  slots.lastCopyNs = Math.round((performance.now() - started) * 1e6)
  slots.backDueNs = dueNs
  slots.backPtsUs = ptsUs
}

/**
 * Promote the waiting frame when its time comes.
 *
 * Returns true when the presented image changed. A due time of zero means the
 * producer set no schedule, and the frame is promoted at once — which is the
 * behaviour at startup, after a seek, and whenever enforcement is off.
 *
 * @experimental
 */
export function promoteIfDue(slots: RetainedSlots, nowNs: number): boolean {
  'worklet'
  if (slots.backImage === null) return false
  if (slots.backDueNs > 0 && nowNs < slots.backDueNs) return false
  // A swap, not a second copy: the surfaces exchange roles and the images go
  // with them, so promotion costs nothing on the GPU.
  const surface = slots.front
  const image = slots.frontImage
  slots.front = slots.back
  slots.frontImage = slots.backImage
  slots.back = surface
  slots.backImage = image
  slots.backDueNs = 0
  slots.backPtsUs = -1
  return true
}
