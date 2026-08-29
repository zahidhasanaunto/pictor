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
  admit,
  collect,
  counters,
  createRing,
  outstanding,
  present,
  retireAll,
  shouldPublish,
  supersede,
  type NativeFrame,
  type Ring,
} from './presentation'
import Native from './NativePictorVideo'

/**
 * A single prepared clip, driven by its own audio.
 *
 * Where the clock, the presentation ring and the native module meet — and the
 * reason a host has none of that to assemble. A host calls {@link tick} once
 * per displayed frame and draws what it is handed.
 *
 * **Audio is authoritative and is never adjusted.** The clock is not slowed,
 * offset or nudged to make video look synchronised; when video is late it drops
 * frames until it catches up. Anything else hides latency instead of fixing it,
 * and desynchronises against everything else on the timeline.
 *
 * Internal until the Pixel 7 gates pass.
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
  /** The frame to draw, or null before the first is due. */
  frame: NativeFrame | null
  /** True only when it differs from last tick — the renderer re-reads then. */
  changed: boolean
  /** Audio-authoritative playhead, microseconds. */
  positionUs: number
  /** Presented frame time minus audio time. Negative means video is late. */
  driftUs: number
}

export interface PlayerStats {
  decoded: number
  nativeDropped: number
  acquired: number
  presented: number
  dropped: number
  retired: number
  outstanding: number
  decodeP50Us: number
  decodeP90Us: number
  decodeP95Us: number
  decodeP99Us: number
  /** Times the decoder's pacing gate held it. Diagnostic. */
  paced: number
  /** The playhead as the decoder sees it, and how far it has fed ahead. */
  decoderPositionUs: number
  lastQueuedPtsUs: number
  /** `image` or `fifo` — which timestamp the decoder could use. */
  ptsSource: string
}

/** RN provides `performance` at runtime; its types are not in this lib. */
declare const performance: { now(): number }

const NANOS_PER_MILLI = 1_000_000

/** Wall clock in nanoseconds, matching `System.nanoTime()`'s unit. */
function nowNanos(): number {
  return Math.round(performance.now() * NANOS_PER_MILLI)
}

/** Frames to take per tick. Enough to catch up, bounded so a tick stays cheap. */
const MAX_DRAIN = 6

/** How long a predecode waits for a frame before giving up. */
const PREDECODE_TIMEOUT_MS = 1_500

export class AndroidVideoPlayer {
  private handle: number
  private clock: ClockState
  private ring: Ring
  private tickCount = 0
  private released = false
  private playing = false
  /**
   * Set when the frame on screen is no longer the frame that should be there.
   *
   * A seek presents its target inside {@link decodeUntilPresentable}, so by the
   * time the next tick runs the ring's presented slot is *already* correct and
   * `present` reports no change — the renderer is never told to re-read, and it
   * keeps drawing the pre-seek picture. Reported position and drift look
   * perfect throughout, which is what makes this one easy to miss: the model is
   * right and only the screen is wrong.
   */
  private republish = false
  readonly info: VideoInfo

  private constructor(handle: number, info: VideoInfo) {
    this.handle = handle
    this.info = info
    this.clock = createClockState(info.sampleRate)
    this.ring = createRing()
  }

  /**
   * Open a local file and decode its first frame.
   *
   * The first frame is decoded **before** anything plays, so the canvas shows a
   * picture from the moment it is prepared and audio never starts against an
   * empty ring. Starting the track first would put the clock ahead of the very
   * first frame, and the first thing the viewer would see is video already
   * behind.
   */
  static prepare(uri: string): AndroidVideoPlayer {
    const native = requireNative()
    const handle = native.prepare(uri)
    const info = native.getInfo(handle) as VideoInfo | null
    if (!info) {
      native.release(handle)
      throw new Error(`prepared ${uri} but it reported no track information`)
    }
    const player = new AndroidVideoPlayer(handle, info)
    player.decodeUntilPresentable(0)
    player.republish = true
    return player
  }

  /**
   * Pull frames until one can be shown at `targetUs`.
   *
   * Used by prepare and seek, which both need a picture on screen before the
   * clock starts moving again. Bounded by a deadline: a source that never
   * yields a frame must not hang the caller.
   */
  private decodeUntilPresentable(targetUs: number): boolean {
    const native = requireNative()
    const deadline = performance.now() + PREDECODE_TIMEOUT_MS
    while (performance.now() < deadline) {
      const raw = native.acquireFrame(this.handle) as RawFrame | null
      if (!raw) continue
      this.ring = admit(this.ring, toFrame(raw), this.releaseFrame, this.tickCount)
      // Present strictly at the target. An earlier version used
      // `max(target, frame.pts)`, which let *any* frame satisfy the wait — so a
      // frame left in the reader from before the flush would end a backward
      // seek, and the screen kept showing the position the user had just left
      // while the readout claimed the new one.
      const shown = present(this.ring, targetUs, this.tickCount)
      this.ring = shown.ring
      if (shown.changed) return true
    }
    return false
  }

  play(): void {
    if (this.released || this.playing) return
    this.playing = true
    this.clock = onResume(this.clock, nowNanos())
    requireNative().play(this.handle)
  }

  pause(): void {
    if (this.released || !this.playing) return
    this.playing = false
    this.clock = onPause(this.clock, nowNanos())
    requireNative().pause(this.handle)
  }

  /**
   * Seek, in the order the pipeline requires.
   *
   * Pause, bump the generation, flush both streams, decode the target, present
   * it, re-base the clock, resume if it was playing. Bumping before the flush
   * is what makes frames already in flight unusable when they land; doing it
   * afterwards would leave a window in which a pre-seek frame is the newest
   * thing available, which is the stale flash the gate looks for.
   */
  seek(positionUs: number): void {
    if (this.released) return
    const native = requireNative()
    const wasPlaying = this.playing
    if (wasPlaying) this.pause()

    const target = Math.max(0, Math.round(positionUs))
    this.ring = supersede(this.ring, this.releaseFrame)
    native.seek(this.handle, target)
    this.ring.generation = this.nativeGeneration()
    this.clock = onSeek(this.clock, target, nowNanos())

    this.decodeUntilPresentable(target)
    this.republish = true

    if (wasPlaying) this.play()
  }

  setRate(rate: number): void {
    if (this.released) return
    this.clock = onRate(this.clock, rate, nowNanos())
    requireNative().setRate(this.handle, rate)
  }

  /**
   * Advance one displayed frame.
   *
   * Read the audio device, drain what the decoder has ready, present the newest
   * frame whose time has come, then collect the leases the renderer has
   * finished with. Bounded throughout; called once per vsync.
   */
  tick(): Tick {
    if (this.released) return { frame: null, changed: false, positionUs: 0, driftUs: 0 }
    const native = requireNative()
    this.tickCount++

    const stamp = native.audioTimestamp(this.handle) as
      | { framePosition: number; nanoTime: number }
      | null
    if (stamp) this.clock = onAudioTimestamp(this.clock, stamp)

    const positionUs = clockPosition(this.clock, nowNanos())
    // The decoder paces itself against this; without it, it runs the file to
    // the end and every frame but the last few is lost in the buffer queue.
    native.setPosition(this.handle, positionUs)

    for (let i = 0; i < MAX_DRAIN; i++) {
      const raw = native.acquireFrame(this.handle) as RawFrame | null
      if (!raw) break
      this.ring = admit(this.ring, toFrame(raw), this.releaseFrame, this.tickCount)
    }

    const shown = present(this.ring, positionUs, this.tickCount)
    this.ring = collect(shown.ring, this.tickCount, this.releaseFrame)

    const changed = shouldPublish(shown.changed, this.republish, shown.frame !== null)
    if (shown.frame !== null) this.republish = false

    return {
      frame: shown.frame,
      changed,
      positionUs,
      driftUs: shown.frame ? driftAgainst(shown.frame.ptsUs, positionUs) : 0,
    }
  }

  stats(): PlayerStats {
    const raw = (requireNative().stats(this.handle) ?? {}) as Record<string, number>
    const c = counters(this.ring)
    return {
      decoded: raw.decoded ?? 0,
      nativeDropped: raw.dropped ?? 0,
      acquired: c.acquired,
      presented: c.presented,
      dropped: c.dropped,
      retired: c.retired,
      outstanding: outstanding(this.ring),
      decodeP50Us: raw.decodeP50Us ?? 0,
      decodeP90Us: raw.decodeP90Us ?? 0,
      decodeP95Us: raw.decodeP95Us ?? 0,
      decodeP99Us: raw.decodeP99Us ?? 0,
      paced: raw.paced ?? 0,
      decoderPositionUs: raw.decoderPositionUs ?? 0,
      lastQueuedPtsUs: raw.lastQueuedPtsUs ?? 0,
      ptsSource: String((raw as unknown as Record<string, unknown>).ptsSource ?? 'none'),
    }
  }

  /** Explicit teardown. Idempotent. Every lease goes back before the player. */
  release(): void {
    if (this.released) return
    this.ring = retireAll(this.ring, this.releaseFrame)
    this.released = true
    this.playing = false
    requireNative().release(this.handle)
  }

  private nativeGeneration(): number {
    const raw = requireNative().stats(this.handle) as { generation?: number } | null
    return raw?.generation ?? this.ring.generation
  }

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

function requireNative() {
  if (!Native) {
    throw new Error(
      '@pictor/video-android: the native module is not installed. It is Android-only and requires minSdkVersion 29.',
    )
  }
  return Native
}
