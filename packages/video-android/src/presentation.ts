/**
 * The presentation ring: explicit leases over borrowed hardware buffers.
 *
 * A frame is an `AHardwareBuffer` the native decoder still owns, and the
 * renderer draws it **asynchronously** — on the UI thread, after the JS call
 * that handed it over has returned. So the arrival of a newer frame says
 * nothing about whether the older one has stopped being drawn. Releasing on
 * that basis frees memory the compositor is still reading; the visible result
 * was a canvas that stayed black while every counter claimed success.
 *
 * So each frame holds a lease for its whole life:
 *
 * ```
 *   free → decoded → presented → retiring → free
 * ```
 *
 * `decoded`   taken from the decoder, not yet shown
 * `presented` handed to the renderer; **never freed while in this state**
 * `retiring`  superseded on screen, but possibly still being drawn
 * `free`      released back to native, exactly once
 *
 * A `retiring` frame becomes free only after {@link RETIRE_LAG_TICKS} further
 * ticks, which is the renderer's chance to have finished with it.
 *
 * Everything here is pure. Buffer lifetime is the part of this adapter that
 * fails silently or fatally rather than visibly, so it is settled in Node.
 *
 * @experimental
 */

/** A borrowed hardware buffer. Not owned by JS; released by id, once. */
export interface NativeFrame {
  id: number
  /** `AHardwareBuffer` address for `Skia.Image.MakeImageFromNativeBuffer`. */
  pointer: bigint
  /** Presentation time in the source, microseconds. */
  ptsUs: number
  generation: number
  width: number
  height: number
}

export type ReleaseFn = (id: number) => void

type SlotState = 'decoded' | 'presented' | 'retiring'

interface Slot {
  frame: NativeFrame
  state: SlotState
  /** Tick at which it entered `retiring`. */
  retiredAt: number
}

export interface Ring {
  readonly capacity: number
  slots: Slot[]
  generation: number
  disposed: boolean
  acquired: number
  presented: number
  dropped: number
  retired: number
}

/**
 * Ticks a superseded frame stays leased before release.
 *
 * One is enough in principle — by the next tick the renderer has been handed
 * its replacement — but the cost of being wrong is a use-after-free on GPU
 * memory, and the cost of being generous is one extra buffer. Two.
 */
export const RETIRE_LAG_TICKS = 2

/**
 * Slots to hold.
 *
 * Sized from what the states actually occupy, not from a guess. One slot is
 * `presented`, and up to {@link RETIRE_LAG_TICKS} more are `retiring` and
 * cannot be reused yet — so a capacity of 4 left frequently a *single* free
 * `decoded` slot, the scheduler could never look more than one frame ahead of
 * the playhead, and steady-state offset sat around two frames behind audio no
 * matter how far ahead the decoder ran.
 *
 * Twelve, sized from measurement rather than taste. At eight the per-tick trace
 * attributed 19% of ticks to **decoder lateness** — the frame that should have
 * been showing was not decoded yet — with scheduler lateness at exactly zero
 * and clock correction under a millisecond. More lookahead was the indicated
 * fix, and the lead can only grow as far as the ring can hold.
 *
 * Each slot is a full-resolution buffer, so this is a memory ceiling as much as
 * a latency budget: at 1080×1920 NV12 roughly 3 MB each, about 36 MB held.
 */
export const DEFAULT_RING_CAPACITY = 12

export function createRing(capacity = DEFAULT_RING_CAPACITY, generation = 1): Ring {
  return {
    capacity: Math.max(2, Math.floor(capacity)),
    slots: [],
    generation,
    disposed: false,
    acquired: 0,
    presented: 0,
    dropped: 0,
    retired: 0,
  }
}

/**
 * The newest decoded frame at or before `positionUs`, without selecting it.
 *
 * The diagnostic counterpart to {@link present}: it answers "was the right
 * frame available", which is what separates a decoder that is behind from a
 * scheduler that missed its tick. Those need opposite fixes, so the question
 * has to be asked without side effects.
 */
export function newestEligible(ring: Ring, positionUs: number): NativeFrame | null {
  let best: NativeFrame | null = null
  for (const slot of ring.slots) {
    if (slot.state === 'retiring') continue
    if (isStale(slot.frame, ring.generation)) continue
    if (slot.frame.ptsUs > positionUs) continue
    if (!best || slot.frame.ptsUs > best.ptsUs) best = slot.frame
  }
  return best
}

/** Buffers currently leased from native. Must stay bounded at steady state. */
export function outstanding(ring: Ring): number {
  return ring.slots.length
}

export function counters(ring: Ring) {
  return {
    acquired: ring.acquired,
    presented: ring.presented,
    dropped: ring.dropped,
    retired: ring.retired,
    outstanding: outstanding(ring),
  }
}

const isStale = (frame: NativeFrame, generation: number) => frame.generation !== generation

/**
 * Take a frame from the decoder.
 *
 * Refused frames are released here, not merely ignored: calling this transfers
 * the lease, so dropping one on the floor would leak a decoder slot and stall
 * decoding a few frames later.
 */
export function admit(ring: Ring, frame: NativeFrame, release: ReleaseFn, tick: number): Ring {
  if (ring.disposed || isStale(frame, ring.generation)) {
    release(frame.id)
    return { ...ring, dropped: ring.dropped + 1 }
  }

  let slots = ring.slots
  let dropped = ring.dropped

  if (slots.length >= ring.capacity) {
    // Evict the oldest *decoded* frame — never a presented or retiring one,
    // whose buffers may still be in use by the renderer.
    const index = slots.findIndex((s) => s.state === 'decoded')
    if (index === -1) {
      // Everything is leased to the renderer. Refuse rather than free something
      // being drawn; the decoder will offer this frame's successor shortly.
      release(frame.id)
      return { ...ring, acquired: ring.acquired + 1, dropped: dropped + 1 }
    }
    release(slots[index]!.frame.id)
    slots = slots.filter((_, i) => i !== index)
    dropped++
  }

  return {
    ...ring,
    slots: [...slots, { frame, state: 'decoded', retiredAt: tick }],
    acquired: ring.acquired + 1,
    dropped,
  }
}

export interface Presentation {
  ring: Ring
  /** The frame the renderer should draw, or null before the first is due. */
  frame: NativeFrame | null
  /** Whether it differs from what was on screen — the renderer only re-reads then. */
  changed: boolean
}

/**
 * Choose what to draw at `positionUs`, and lease it.
 *
 * The newest frame whose presentation time has come. Everything older than it
 * is dropped in the same pass rather than shown in turn: walking intermediate
 * frames is how video stays a second behind audio indefinitely instead of
 * converging. The audio clock is never adjusted to meet the video — video
 * catches up, always.
 */
export function present(ring: Ring, positionUs: number, tick: number): Presentation {
  if (ring.disposed) return { ring, frame: null, changed: false }

  const current = ring.slots.find((s) => s.state === 'presented') ?? null

  let chosenIndex = -1
  for (let i = 0; i < ring.slots.length; i++) {
    const slot = ring.slots[i]!
    if (slot.state !== 'decoded') continue
    if (isStale(slot.frame, ring.generation)) continue
    if (slot.frame.ptsUs <= positionUs) chosenIndex = i
  }

  if (chosenIndex === -1) {
    // Nothing new is due. Hold what is on screen — a held frame reads as a
    // pause, a blank one reads as a fault.
    return { ring, frame: current?.frame ?? null, changed: false }
  }

  const chosen = ring.slots[chosenIndex]!
  const slots: Slot[] = []
  for (let i = 0; i < ring.slots.length; i++) {
    const slot = ring.slots[i]!
    if (i === chosenIndex) {
      slots.push({ ...slot, state: 'presented' })
    } else if (slot.state === 'decoded' && slot.frame.ptsUs < chosen.frame.ptsUs) {
      // Overtaken while catching up. Still leased until `collect`, because they
      // were never drawn and can be freed as soon as collection runs.
      //
      // Deliberately **not** counted as dropped here: `collect` will count it
      // retired, and counting it in both made the audit read
      // `retired + dropped + outstanding > acquired` — a mismatch that looks
      // like a double release and is only a double count.
      slots.push({ ...slot, state: 'retiring', retiredAt: tick - RETIRE_LAG_TICKS })
    } else if (slot.state === 'presented') {
      slots.push({ ...slot, state: 'retiring', retiredAt: tick })
    } else {
      slots.push(slot)
    }
  }

  return {
    ring: { ...ring, slots, presented: ring.presented + 1 },
    frame: chosen.frame,
    changed: true,
  }
}

/**
 * Release the leases the renderer has finished with.
 *
 * Called once per tick. A `retiring` frame is freed only once
 * {@link RETIRE_LAG_TICKS} have passed since it left the screen.
 */
export function collect(ring: Ring, tick: number, release: ReleaseFn): Ring {
  if (ring.slots.length === 0) return ring
  const keep: Slot[] = []
  let retired = ring.retired
  for (const slot of ring.slots) {
    if (slot.state === 'retiring' && tick - slot.retiredAt >= RETIRE_LAG_TICKS) {
      release(slot.frame.id)
      retired++
    } else {
      keep.push(slot)
    }
  }
  return keep.length === ring.slots.length ? ring : { ...ring, slots: keep, retired }
}

/**
 * A seek, or a new source.
 *
 * Bumps the generation so frames still in flight are refused on arrival, and
 * frees everything not currently on screen. **The presented frame is kept**: it
 * is the only thing standing between the viewer and a black canvas while the
 * decoder reaches the new position. It can never be presented again — its
 * generation is gone — and it is freed when a current frame replaces it.
 */
export function supersede(ring: Ring, release: ReleaseFn): Ring {
  const keep: Slot[] = []
  let dropped = ring.dropped
  for (const slot of ring.slots) {
    if (slot.state === 'presented') keep.push(slot)
    else {
      release(slot.frame.id)
      dropped++
    }
  }
  return { ...ring, slots: keep, generation: ring.generation + 1, dropped }
}

/**
 * Whether the renderer must re-read the presented frame this tick.
 *
 * `present` reports a change only when it *chooses* a different frame. That is
 * not the same question as "does the screen need updating", and the gap between
 * them is a real defect: a seek presents its target while decoding it, so by the
 * next tick the ring is already correct, `present` reports no change, and the
 * renderer is never told — leaving the pre-seek picture on screen while position
 * and drift both read perfectly. The model is right and only the screen is
 * wrong, which is the hardest kind of bug to see in a diagnostic readout.
 *
 * So a seek or a fresh prepare raises `pending`, and it stays raised until there
 * is actually a frame to publish.
 */
export function shouldPublish(
  presentChanged: boolean,
  pending: boolean,
  hasFrame: boolean,
): boolean {
  if (!hasFrame) return false
  return presentChanged || pending
}

/** Final teardown. Idempotent; refuses everything afterwards. */
export function retireAll(ring: Ring, release: ReleaseFn): Ring {
  if (ring.disposed) return ring
  for (const slot of ring.slots) release(slot.frame.id)
  return {
    ...ring,
    slots: [],
    generation: ring.generation + 1,
    disposed: true,
    retired: ring.retired + ring.slots.length,
  }
}
