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
  newestEligible,
  DEFAULT_RING_CAPACITY,
  outstanding,
  present,
  retireAll,
  shouldPublish,
  supersede,
  type NativeFrame,
  type Ring,
} from './presentation'
import {
  createSyncTrace,
  record as recordTick,
  syncReport,
  type SyncReport,
  type SyncTrace,
} from './syncTrace'
import {
  createDriftMonitor,
  driftReport,
  markDiscontinuity,
  recordDrift,
  type DriftMonitor,
  type DriftReport,
} from './drift'
import Native from './NativePictorVideo'

/** @experimental */
export interface PrepareOptions {
  /**
   * How many images the `ImageReader` pool may hold.
   *
   * Sizing this is a real trade: the pool must comfortably exceed the largest
   * number of images held at once — the presentation ring, plus frames in
   * flight, plus the one on screen — but every slot is a full-resolution
   * buffer, so an oversized pool is graphics memory spent for nothing.
   *
   * Omit to take the adapter's default.
   */
  maxImages?: number
}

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
  /** Most images held at once, so the pool can be sized against evidence. */
  peakHeld: number
  /** The pool size in force. */
  poolSize: number
  /** Which presentation lane this session leased. */
  laneId: number
  /** Which incarnation of that lane; changes when its reader is rebuilt. */
  laneGeneration: number
  /** Lanes currently leased, and lanes open at all. At most two. */
  lanesBusy: number
  lanesOpen: number
  /** `Debug.getNativeHeapAllocatedSize()`, the number the cutoff watches. */
  nativeHeapBytes: number
  /** SkImages the host reports creating and disposing. */
  skImagesCreated: number
  skImagesDisposed: number
  /**
   * Output buffers released while the input gate was shut.
   *
   * The decoupling proof. Under a polling loop that gates both together this is
   * zero by construction; a healthy async pipeline shows a large share here.
   */
  outputWhilePaced: number
  inputCallbacks: number
  outputCallbacks: number
  /** Input buffers held back by pacing right now. Should stay small. */
  retainedInput: number
  /** Feed lead, so it can be checked against the ring's capacity in time. */
  leadBudgetUs: number
  lastError: string
  /** Codec output released → image acquired, mean microseconds. */
  acquireLatencyUs: number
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
 * Frames are selected at the audio position. Nothing is presented early.
 *
 * An earlier revision selected against `position + 33 ms` to compensate for
 * select-to-display latency. That is presenting future video, and it was wrong
 * twice: it shows the viewer a frame before its moment, and it corrupted the
 * diagnosis — "expected frame" was computed against the same shifted reference,
 * so the trace reported a *constant one-frame decoder lateness* that was
 * entirely an artefact of asking for a frame that was not due yet.
 *
 * The honest reference is the audio instant, and quantisation to the frame grid
 * is then a bounded consequence rather than something to compensate away.
 */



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
  private trace: SyncTrace
  private lastTickNanos = 0
  private lastPredictedUs = 0
  /** Refreshed by `stats()`, read on the frame path without allocating. */
  private lastKnownLeadUs = 0
  readonly info: VideoInfo

  private constructor(handle: number, info: VideoInfo) {
    this.handle = handle
    this.info = info
    this.clock = createClockState(info.sampleRate)
    this.ring = createRing()
    this.drift = createDriftMonitor(info.fps)
    this.trace = createSyncTrace(info.fps)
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
  /**
   * Publish the presentation surface host object on the JS runtime.
   *
   * It is captured into a worklet closure from there; the UI runtime has its
   * own global and does not see this one.
   */
  static installVideoSurface(): boolean {
    return requireNative().installVideoSurface()
  }

  static prepare(uri: string, options?: PrepareOptions): AndroidVideoPlayer {
    const native = requireNative()
    const handle = native.prepare(uri, options?.maxImages ?? 0)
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
    const now = nowNanos()
    const framePosition = native.audioFramePosition(this.handle)
    let rawAgeUs = 0
    let correctionUs = 0
    if (framePosition >= 0) {
      const nanoTime = native.audioNanoTime(this.handle)
      if (nanoTime >= 0) {
        rawAgeUs = Math.max(0, Math.round((now - nanoTime) / 1_000))
        // How far the device's own account moved our extrapolation. A large
        // value means the timestamp was stale or the baseline is wrong, and is
        // a different fault from the decoder or the scheduler being late.
        const predicted = clockPosition(this.clock, now)
        this.clock = onAudioTimestamp(this.clock, { framePosition, nanoTime })
        correctionUs = clockPosition(this.clock, now) - predicted
      }
    }

    const positionUs = clockPosition(this.clock, now)
    // The decoder paces itself against this; without it, it runs the file to
    // the end and every frame but the last few is lost in the buffer queue.
    native.setPosition(this.handle, positionUs)

    for (let i = 0; i < MAX_DRAIN; i++) {
      const raw = native.acquireFrame(this.handle) as RawFrame | null
      if (!raw) break
      this.ring = admit(this.ring, toFrame(raw), this.releaseFrame, this.tickCount)
    }

    // Asked before selection and without side effects, so "was the frame
    // there" and "was it chosen" stay separable.
    const eligible = newestEligible(this.ring, positionUs)
    const shown = present(this.ring, positionUs, this.tickCount)
    this.ring = collect(shown.ring, this.tickCount, this.releaseFrame)

    if (this.playing) {
      // `stats()` is deliberately **not** called here. It returns a bridge
      // object, and minting a JSI host object ~80 times a second crashed the
      // process: Skia's `~JsiHostObject` runs `RuntimeLifecycleMonitor::
      // removeListener` and segfaults when Hermes finalises it on its GC
      // thread. The frame path must allocate nothing that outlives the tick.
      // The decoder lead is whatever the last periodic sample saw.
      this.trace = recordTick(this.trace, {
        audioUs: positionUs,
        rawAgeUs,
        correctionUs,
        newestEligiblePtsUs: eligible?.ptsUs ?? null,
        presentedPtsUs: shown.frame?.ptsUs ?? null,
        tickIntervalUs: this.lastTickNanos === 0 ? 0 : Math.round((now - this.lastTickNanos) / 1_000),
        queueDepth: outstanding(this.ring),
        decoderLeadUs: this.lastKnownLeadUs - positionUs,
      })
    }
    this.lastTickNanos = now
    void this.lastPredictedUs

    const changed = shouldPublish(shown.changed, this.republish, shown.frame !== null)
    if (shown.frame !== null) this.republish = false

    const driftUs = shown.frame ? driftAgainst(shown.frame.ptsUs, positionUs) : 0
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

  /**
   * Install the worklet-safe controller for this session.
   *
   * After this the UI runtime reads the clock and selects frames directly; JS
   * keeps only play/pause/seek/rate and throttled diagnostics.
   */
  installController(): boolean {
    if (this.released) return false
    return requireNative().installController(this.handle)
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

  /**
   * Whether the feed lead and the ring can both be satisfied at once.
   *
   * The lead is measured in media time and the ring in frames; if the lead
   * exceeds what the ring can hold, the ring evicts frames that have not been
   * shown. That mismatch cost half of every decoded frame once, so it is
   * checked rather than remembered.
   */
  leadFitsRing(leadUs: number): boolean {
    const fps = Number.isFinite(this.info.fps) && this.info.fps > 0 ? this.info.fps : 30
    return leadUs <= Math.round((DEFAULT_RING_CAPACITY / fps) * 1_000_000)
  }

  /** Per-tick decomposition: which cause is responsible for a late picture. */
  syncReport(): SyncReport {
    return syncReport(this.trace)
  }

  stats(): PlayerStats {
    const raw = (requireNative().stats(this.handle) ?? {}) as Record<string, number>
    this.lastKnownLeadUs = raw.lastQueuedPtsUs ?? 0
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
      peakHeld: raw.peakHeld ?? 0,
      poolSize: raw.poolSize ?? 0,
      laneId: raw.laneId ?? 0,
      laneGeneration: raw.laneGeneration ?? 0,
      lanesBusy: raw.lanesBusy ?? 0,
      lanesOpen: raw.lanesOpen ?? 0,
      nativeHeapBytes: raw.nativeHeapBytes ?? 0,
      skImagesCreated: this.skImagesCreated,
      skImagesDisposed: this.skImagesDisposed,
      outputWhilePaced: raw.outputWhilePaced ?? 0,
      inputCallbacks: raw.inputCallbacks ?? 0,
      outputCallbacks: raw.outputCallbacks ?? 0,
      retainedInput: raw.retainedInput ?? 0,
      leadBudgetUs: raw.leadBudgetUs ?? 0,
      lastError: String((raw as unknown as Record<string, unknown>).lastError ?? ''),
      acquireLatencyUs: raw.acquireLatencyUs ?? 0,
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

export function requireNative() {
  if (!Native) {
    throw new Error(
      '@pictor/video-android: the native module is not installed. It is Android-only and requires minSdkVersion 29.',
    )
  }
  return Native
}
