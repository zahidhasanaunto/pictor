import {
  clockPosition,
  createClockState,
  driftAgainst,
  onAudioTimestamp,
  onPause,
  onRate,
  onResume,
  onSeek,
  type ClockState,
} from './clock'
import {
  acquire,
  chooseFrame,
  createFrameQueue,
  releaseAll,
  releaseSuperseded,
  type FrameQueue,
  type NativeFrame,
} from './frames'
import Native from './NativePictorVideo'

/**
 * A single prepared clip, driven by its own audio.
 *
 * This is where the clock and the frame queue meet the native module, and it
 * exists so that **no host has to assemble them**. The brief for this milestone
 * is explicit that the example must not own clock, frame-selection or
 * synchronisation logic; the way to guarantee that is to leave nothing for it
 * to own. A host calls {@link tick} once per displayed frame and draws what it
 * is handed.
 *
 * Internal until the Pixel 7 measurements validate the surface.
 *
 * @experimental
 */

export interface VideoInfo {
  durationUs: number
  width: number
  height: number
  rotation: number
  fps: number
  sampleRate: number
  hasAudio: boolean
  rateSupported: boolean
}

export interface Tick {
  /** The buffer to draw, or null before the first frame is ready. */
  frame: NativeFrame | null
  /** Audio-authoritative playhead, microseconds. */
  positionUs: number
  /** Frame time minus audio time. The five-minute gate reports this. */
  driftUs: number
}

export interface PlayerStats {
  decoded: number
  dropped: number
  queued: number
  queueDropped: number
  late: number
  decodeP50Us: number
  decodeP90Us: number
  decodeP95Us: number
  decodeP99Us: number
}

/** RN provides `performance` at runtime; its types are not in this lib. */
declare const performance: { now(): number }

const NANOS_PER_MILLI = 1_000_000

/** Wall clock in nanoseconds, matching `System.nanoTime()`'s unit. */
function nowNanos(): number {
  return Math.round(performance.now() * NANOS_PER_MILLI)
}

export class AndroidVideoPlayer {
  private handle: number
  private clock: ClockState
  private queue: FrameQueue
  private released = false
  readonly info: VideoInfo

  private constructor(handle: number, info: VideoInfo) {
    this.handle = handle
    this.info = info
    this.clock = createClockState(info.sampleRate)
    this.queue = createFrameQueue()
  }

  /** Open a local file. Throws with the native reason if it cannot be played. */
  static prepare(uri: string): AndroidVideoPlayer {
    const native = requireNative()
    const handle = native.prepare(uri)
    const info = native.getInfo(handle) as VideoInfo | null
    if (!info) {
      native.release(handle)
      throw new Error(`prepared ${uri} but it reported no track information`)
    }
    return new AndroidVideoPlayer(handle, info)
  }

  play(): void {
    if (this.released) return
    this.clock = onResume(this.clock, nowNanos())
    requireNative().play(this.handle)
  }

  pause(): void {
    if (this.released) return
    this.clock = onPause(this.clock, nowNanos())
    requireNative().pause(this.handle)
  }

  /**
   * Seek, and make every frame already decoded unusable.
   *
   * The queue's generation is bumped here as well as natively. Both are needed:
   * native stops *producing* frames for the old position, and the queue stops
   * *drawing* the ones it has already taken. Bumping only one leaves a window
   * in which a pre-seek frame is still the newest thing available — which is
   * the stale-frame flash the gate looks for.
   */
  seek(positionUs: number): void {
    if (this.released) return
    const target = Math.max(0, Math.round(positionUs))
    this.queue = releaseSuperseded(this.queue, this.releaseFrame)
    this.clock = onSeek(this.clock, target, nowNanos())
    requireNative().seek(this.handle, target)
    // Native bumped its own generation during `seek`; adopt it so frames
    // decoded after this point are recognised as current.
    this.queue.generation = this.nativeGeneration()
  }

  setRate(rate: number): void {
    if (this.released) return
    this.clock = onRate(this.clock, rate, nowNanos())
    requireNative().setRate(this.handle, rate)
  }

  /**
   * Advance one displayed frame.
   *
   * Reads the audio device, drains whatever the decoder has ready, and returns
   * the newest frame at or before the audio position. Called once per vsync;
   * everything in it is bounded.
   */
  tick(): Tick {
    if (this.released) return { frame: null, positionUs: 0, driftUs: 0 }
    const native = requireNative()
    const now = nowNanos()

    const stamp = native.audioTimestamp(this.handle) as
      | { framePosition: number; nanoTime: number }
      | null
    if (stamp) this.clock = onAudioTimestamp(this.clock, stamp)

    const positionUs = clockPosition(this.clock, now)

    // Drain what is ready, bounded so a backlog cannot stall a frame.
    for (let i = 0; i < MAX_DRAIN; i++) {
      const raw = native.acquireFrame(this.handle) as RawFrame | null
      if (!raw) break
      this.queue = acquire(this.queue, toFrame(raw), this.releaseFrame, positionUs)
    }

    const frame = chooseFrame(this.queue, positionUs)
    return {
      frame,
      positionUs,
      driftUs: frame ? driftAgainst(frame.ptsUs, positionUs) : 0,
    }
  }

  stats(): PlayerStats {
    const native = requireNative()
    const raw = (native.stats(this.handle) ?? {}) as Record<string, number>
    return {
      decoded: raw.decoded ?? 0,
      dropped: raw.dropped ?? 0,
      queued: this.queue.frames.length,
      queueDropped: this.queue.dropped,
      late: this.queue.late,
      decodeP50Us: raw.decodeP50Us ?? 0,
      decodeP90Us: raw.decodeP90Us ?? 0,
      decodeP95Us: raw.decodeP95Us ?? 0,
      decodeP99Us: raw.decodeP99Us ?? 0,
    }
  }

  /**
   * Explicit teardown. Idempotent.
   *
   * Every borrowed buffer goes back before the native player does, because
   * releasing the player first would free the reader those slots point into.
   */
  release(): void {
    if (this.released) return
    this.queue = releaseAll(this.queue, this.releaseFrame)
    this.released = true
    requireNative().release(this.handle)
  }

  private nativeGeneration(): number {
    const raw = requireNative().stats(this.handle) as { generation?: number } | null
    return raw?.generation ?? this.queue.generation
  }

  /** Bound to the instance so the queue can call it without knowing the handle. */
  private releaseFrame = (id: number): void => {
    requireNative().releaseFrame(this.handle, id)
  }
}

interface RawFrame {
  id: number
  pointer: string
  ptsUs: number
  generation: number
  width: number
  height: number
}

/**
 * The pointer crosses as an **unsigned** decimal string; BigInt is what Skia
 * wants. Unsigned matters: a signed 64-bit address with the high bit set makes
 * Skia's `asUint64` throw rather than draw.
 */
function toFrame(raw: RawFrame): NativeFrame {
  return {
    id: raw.id,
    pointer: BigInt(raw.pointer),
    ptsUs: raw.ptsUs,
    generation: raw.generation,
    width: raw.width,
    height: raw.height,
  }
}

/** How many decoded frames to take in one tick before drawing. */
const MAX_DRAIN = 4

function requireNative() {
  if (!Native) {
    throw new Error(
      '@pictor/video-android: the native module is not installed. It is Android-only and requires minSdkVersion 29.',
    )
  }
  return Native
}
