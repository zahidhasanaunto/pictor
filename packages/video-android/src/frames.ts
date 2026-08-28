/**
 * Frame ownership and source-keyed generations.
 *
 * A `NativeFrame` is a **borrowed** `AHardwareBuffer`. The native side acquired
 * it from an `ImageReader` and still holds it; this queue decides when it goes
 * back. Two rules, each with a real failure on the other side of it:
 *
 * **One owner, one release point.** Every frame that enters this queue leaves
 * through exactly one `release` call — dropped for capacity, superseded by a
 * seek, or disposed. Releasing twice frees a buffer the compositor may still be
 * reading; never releasing exhausts the `ImageReader` and decoding stalls.
 *
 * **Generations are bumped by seek, replacement and disposal.** Decoding is
 * asynchronous, so frames for the moment the user just left are still arriving
 * after they stop being wanted. They are released instead of drawn, which is
 * the whole mechanism behind "no stale frame after a seek".
 *
 * Pure and immutable: none of this needs a device to be tested, and all of it
 * needs to be right before one is involved.
 *
 * @experimental
 */

/** A borrowed hardware buffer. Not owned by JS; must be released by id. */
export interface NativeFrame {
  /** Native slot id. The only thing `release` needs, and the only thing it takes. */
  id: number
  /** `AHardwareBuffer` address, for `Skia.Image.MakeImageFromNativeBuffer`. */
  pointer: bigint
  /** Presentation time in the *source*, microseconds. */
  ptsUs: number
  generation: number
  width: number
  height: number
}

/** Hands a buffer back to the native side. Called exactly once per frame. */
export type ReleaseFn = (id: number) => void

export interface FrameQueue {
  frames: NativeFrame[]
  readonly capacity: number
  generation: number
  disposed: boolean
  /** Frames released without being shown, because the queue was full. */
  dropped: number
  /** Frames that arrived after their presentation time had already passed. */
  late: number
}

/**
 * How many decoded frames to hold.
 *
 * Small on purpose. Each is a full-resolution hardware buffer — at 1080×1920
 * roughly 8 MB — so this is a memory ceiling as much as a latency budget. Deep
 * enough to absorb a decode hiccup between vsyncs, shallow enough that a seek
 * throws away little work.
 */
export const DEFAULT_FRAME_CAPACITY = 3

export function createFrameQueue(
  capacity = DEFAULT_FRAME_CAPACITY,
  generation = 1,
): FrameQueue {
  return {
    frames: [],
    capacity: Math.max(1, Math.floor(capacity)),
    generation,
    disposed: false,
    dropped: 0,
    late: 0,
  }
}

/**
 * The next generation.
 *
 * Monotonic rather than a wrapping counter, so a value can never be current
 * twice — a frame from long ago must not be mistaken for a current one because
 * the counter came round.
 */
export function nextGeneration(generation: number): number {
  return generation + 1
}

/** Whether a frame belongs to any moment other than the current one. */
export function isStale(frame: NativeFrame, generation: number): boolean {
  return frame.generation !== generation
}

/**
 * Take a frame from the decoder.
 *
 * Anything not wanted is released here rather than merely dropped, because the
 * caller has already handed over ownership by calling this.
 */
export function acquire(
  queue: FrameQueue,
  frame: NativeFrame,
  release: ReleaseFn,
  nowUs?: number,
): FrameQueue {
  if (queue.disposed || isStale(frame, queue.generation)) {
    release(frame.id)
    return { ...queue, dropped: queue.dropped + 1 }
  }

  const late = nowUs !== undefined && frame.ptsUs < nowUs ? queue.late + 1 : queue.late
  const frames = [...queue.frames, frame]
  let dropped = queue.dropped
  // Drop from the front: the oldest frame is the one whose moment has most
  // certainly passed.
  while (frames.length > queue.capacity) {
    const evicted = frames.shift()!
    release(evicted.id)
    dropped++
  }
  return { ...queue, frames, dropped, late }
}

/**
 * The frame to draw at `positionUs` — the newest one at or before it.
 *
 * Returns the last frame rather than nothing once the playhead runs past
 * everything queued: holding the previous picture while the decoder catches up
 * reads as a brief stall, whereas returning null reads as a black flash.
 */
export function chooseFrame(queue: FrameQueue, positionUs: number): NativeFrame | null {
  if (queue.disposed) return null
  let chosen: NativeFrame | null = null
  for (const frame of queue.frames) {
    if (isStale(frame, queue.generation)) continue
    if (frame.ptsUs <= positionUs) chosen = frame
    else break
  }
  return chosen
}

/** Give one frame back, if this queue still holds it. */
export function release(queue: FrameQueue, id: number, release: ReleaseFn): FrameQueue {
  const index = queue.frames.findIndex((f) => f.id === id)
  if (index === -1) return queue
  release(queue.frames[index]!.id)
  const frames = queue.frames.slice()
  frames.splice(index, 1)
  return { ...queue, frames }
}

/**
 * Everything currently held is no longer wanted: a seek, or a new source.
 *
 * Bumping the generation is what makes frames *still in flight* unusable when
 * they arrive — releasing the queue alone would not, and those in-flight frames
 * are exactly the ones that flash the pre-seek moment.
 */
export function releaseSuperseded(queue: FrameQueue, release: ReleaseFn): FrameQueue {
  for (const frame of queue.frames) release(frame.id)
  return { ...queue, frames: [], generation: nextGeneration(queue.generation) }
}

/**
 * Final teardown. Idempotent, and refuses everything afterwards.
 *
 * Idempotent because disposal races with in-flight callbacks by nature, and a
 * second disposal double-releasing would be a use-after-free rather than a
 * tidy-up.
 */
export function releaseAll(queue: FrameQueue, release: ReleaseFn): FrameQueue {
  if (queue.disposed) return queue
  for (const frame of queue.frames) release(frame.id)
  return {
    ...queue,
    frames: [],
    generation: nextGeneration(queue.generation),
    disposed: true,
  }
}
