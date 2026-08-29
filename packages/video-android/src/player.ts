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
import {
  createDriftMonitor,
  driftReport,
  markDiscontinuity,
  recordDrift,
  type DriftMonitor,
  type DriftReport,
} from './drift'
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
  /** Stages of the last seek: where it got to, so a failure is locatable. */
  seekTargetUs: number
  seekApplied: boolean
  seekInputFed: number
  seekFirstOutputPtsUs: number
  /** Ownership ledgers. Each pair must be equal once the session is released. */
  imagesAcquired: number
  imagesClosed: number
  buffersAcquired: number
  buffersReleased: number
  outputBuffersReleased: number
  /** Live handle-map size. A lease never returned shows here. */
  heldCount: number
  /** `Debug.getNativeHeapAllocatedSize()`, the number the cutoff watches. */
  nativeHeapBytes: number
  /** SkImages the host reports creating and disposing. */
  skImagesCreated: number
  skImagesDisposed: number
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

/**
 * How far ahead of the audio clock to select frames.
 *
 * A frame chosen now is not on screen now: it is converted on the UI thread and
 * composited at the next vsync or the one after. Selecting against the bare
 * audio position therefore puts the *displayed* picture systematically late —
 * measured at p50 48 ms, roughly a frame and a half at 30fps, which is a real
 * lag a viewer can see and not a measurement artefact.
 *
 * So video is scheduled for the moment it will actually appear. This is **not**
 * an adjustment to the clock: audio is untouched and remains authoritative, and
 * the drift figure is measured against the same display reference it schedules
 * to, so the metric cannot be flattered by the compensation.
 *
 * Two vsyncs at 60Hz. Empirical — see the drift figures in the README.
 */
const PRESENTATION_LEAD_US = 33_000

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
  private drift: DriftMonitor
  /** Reported by the host, which is the only place SkImages are made. */
  private skImagesCreated = 0
  private skImagesDisposed = 0
  readonly info: VideoInfo

  private constructor(handle: number, info: VideoInfo) {
    this.handle = handle
    this.info = info
    this.clock = createClockState(info.sampleRate)
    this.ring = createRing()
    this.drift = createDriftMonitor(info.fps)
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
    player.drift = markDiscontinuity(player.drift, 0)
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
    // Resuming moves the playhead discontinuously against the audio device, so
    // the offset in the frames that follow is a transient, not a sync failure.
    this.drift = markDiscontinuity(this.drift, clockPosition(this.clock, nowNanos()))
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
    this.drift = markDiscontinuity(this.drift, target)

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

    // Two numeric reads, no per-tick allocation. -1 means the device has no
    // valid timestamp yet, which is a state and not a position.
    const framePosition = native.audioFramePosition(this.handle)
    if (framePosition >= 0) {
      const nanoTime = native.audioNanoTime(this.handle)
      if (nanoTime >= 0) {
        this.clock = onAudioTimestamp(this.clock, { framePosition, nanoTime })
      }
    }

    const positionUs = clockPosition(this.clock, nowNanos())
    // The decoder paces itself against this; without it, it runs the file to
    // the end and every frame but the last few is lost in the buffer queue.
    native.setPosition(this.handle, positionUs)

    for (let i = 0; i < MAX_DRAIN; i++) {
      const raw = native.acquireFrame(this.handle) as RawFrame | null
      if (!raw) break
      this.ring = admit(this.ring, toFrame(raw), this.releaseFrame, this.tickCount)
    }

    // The reference the frame will be judged at when it is actually visible.
    const displayUs = positionUs + PRESENTATION_LEAD_US
    const shown = present(this.ring, displayUs, this.tickCount)
    this.ring = collect(shown.ring, this.tickCount, this.releaseFrame)

    const changed = shouldPublish(shown.changed, this.republish, shown.frame !== null)
    if (shown.frame !== null) this.republish = false

    // Against `displayUs`, not `positionUs`: the honest question is whether the
    // frame is right for the instant it is seen, and scheduling to one
    // reference while scoring against another would make the number meaningless
    // in whichever direction happened to look better.
    const driftUs = shown.frame ? driftAgainst(shown.frame.ptsUs, displayUs) : 0
    // Only while actually playing, and only inside the media.
    //
    // A held frame during pause has an offset that grows with wall time. So
    // does the last frame after the clip ends, and that one is worse: it looks
    // like ordinary playback and quietly doubled the steady-state figure when a
    // twenty-second run was measured against a ten-second clip. There is
    // nothing to be in sync *with* past the end.
    const insideMedia =
      this.info.durationUs <= 0 || positionUs < this.info.durationUs - this.frameUs()
    if (shown.frame && this.playing && insideMedia) {
      this.drift = recordDrift(this.drift, driftUs, positionUs)
    }

    return {
      frame: shown.frame,
      changed,
      positionUs,
      driftUs,
    }
  }

  private frameUs(): number {
    const fps = Number.isFinite(this.info.fps) && this.info.fps > 0 ? this.info.fps : 30
    return Math.round(1_000_000 / fps)
  }

  /**
   * The isolation stage. Debug-only.
   *
   * 1 audio only · 2 decode without rendering · 3 acquire and close natively ·
   * 4 import to Skia and dispose without displaying · 5 present through the
   * ring · 6 pause on one frame. Stages 1–3 are enforced natively; 4 and 6 are
   * the host's to honour.
   */
  setStage(stage: number): void {
    if (this.released) return
    requireNative().setStage(this.handle, stage)
  }

  /** Told by the host so the ledger covers Skia's side of the lifetime too. */
  countSkImage(created: number, disposed: number): void {
    this.skImagesCreated += created
    this.skImagesDisposed += disposed
  }

  /** Steady-state offset, reported apart from startup, seek and resume. */
  driftReport(): DriftReport {
    return driftReport(this.drift)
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
      seekTargetUs: raw.seekTargetUs ?? -1,
      seekApplied: Boolean((raw as unknown as Record<string, unknown>).seekApplied),
      seekInputFed: raw.seekInputFed ?? 0,
      seekFirstOutputPtsUs: raw.seekFirstOutputPtsUs ?? -1,
      imagesAcquired: raw.imagesAcquired ?? 0,
      imagesClosed: raw.imagesClosed ?? 0,
      buffersAcquired: raw.buffersAcquired ?? 0,
      buffersReleased: raw.buffersReleased ?? 0,
      outputBuffersReleased: raw.outputBuffersReleased ?? 0,
      heldCount: raw.heldCount ?? 0,
      nativeHeapBytes: raw.nativeHeapBytes ?? 0,
      skImagesCreated: this.skImagesCreated,
      skImagesDisposed: this.skImagesDisposed,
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
