import { Skia, type SkImage } from '@shopify/react-native-skia'
import { useEffect, useRef, useState } from 'react'
import { AppState, type AppStateStatus } from 'react-native'
import {
  runOnUI,
  useDerivedValue,
  useFrameCallback,
  useSharedValue,
  type SharedValue,
} from 'react-native-reanimated'
import {
  emptyTickAccounting,
  frameLoopShouldRun,
  noteFrameLoopDecision,
  unaccountedTicks,
  type TickAccounting,
} from './frameLoop'
import { externalTextureInfo } from './externalTexture'
import { pacingDecision } from './presentationPacing'
import {
  liveRingResources,
  releaseRing,
  poolStatus,
  setPoolContext,
  type PresentationRing,
  acquireIntoRing,
  displayedImage,
  readSubmittedMarker,
  emptyPresentationRing,
  ensureRing,
  invalidateQueued,
  occupancy,
  promoteDue,
} from './presentationRing'
import {
  decodeTextureMatrix,
  textureTransformFor,
  type TextureTransformList,
} from './textureMatrix'

/**
 * Fields of the canonical per-frame sample. Mirrors `FrameClock.Field`.
 *
 * @experimental
 */
/**
 * The picture handed to composition, and when.
 *
 * Scored at submission because that is the boundary this process controls.
 * Physical scanout happens later, is not observed here, and adds a delay common
 * to every frame.
 *
 * @experimental
 */
export interface SubmissionRecord {
  frameId: number
  epoch: number
  ptsUs: number
  /** How long this frame remains the correct picture, in project time. */
  intervalUs: number
  submittedNs: number
  /** What the texture reported holding at acquisition. */
  texturePtsUs: number
  /** Which ring slot carried it. */
  slot: number
  occupancy: number
  /**
   * The frame index read out of the slot's pixels, and out of the picture
   * handed to composition.
   *
   * -1 when the probe was off or the band could not be read, with
   * `markerFailure` saying which. The two are recorded separately because a
   * wrapped texture aliases storage the ring may redraw, and a disagreement
   * between them is that storage changing underneath composition.
   */
  acquiredMarker: number
  submittedMarker: number
  /** Empty when the band was read; otherwise why it was not. */
  markerFailure: string
  /**
   * The picture's whole life, so one row can be attributed.
   *
   * When it was acquired, when it was due for presentation, when it was
   * promoted. Without these, a late submission cannot be separated into a late
   * arrival, a long wait for its due time, and a slow promotion.
   */
  acquiredNs: number
  dueNs: number
  promotedNs: number
  /**
   * Rendering error against the frame the submitted band names.
   *
   * Background level in 0..255 and bar position in 0..1 of height, both -1 when
   * not measured. Deliberately scored against the frame that arrived rather
   * than the frame that was wanted: a picture at the wrong instant, drawn
   * correctly, is a different defect from the right picture drawn wrongly.
   */
  levelDelta: number
  barDelta: number
}

/** How many submissions are retained. @experimental */
export const SUBMISSION_RING = 4096

export const SampleField = {
  Id: 0,
  Generation: 1,
  PtsUs: 2,
  MetadataNs: 3,
  ReleaseNs: 4,
  AvailableNs: 5,
  ConsumedNs: 6,
  AnchorPositionUs: 7,
  AnchorNs: 8,
  RateMilli: 9,
  PositionAtReleaseUs: 10,
  PositionAtConsumptionUs: 11,
  Flags: 12,
  AnchorAgeNs: 13,
  Coalesced: 14,
  /** Which playlist window the frame came from. Pairs a frame with a clip. */
  WindowIndex: 15,
  /**
   * What the texture reported holding after the acquisition.
   *
   * `-1` when the texture gave no usable timestamp. A disagreement with
   * {@link SampleField.PtsUs} means the frame on screen is not the one the
   * record describes — a mislabelled frame rather than a late one, and the two
   * are indistinguishable afterwards without this.
   */
  TexturePtsUs: 16,
} as const

/**
 * The four timings a frame has, kept apart on purpose.
 *
 * Collapsing them is what produced a "displayed offset" that was really
 * scheduling offset, and read two frames worse than reality.
 *
 * @experimental
 */
export interface FrameTimings {
  /** Media position at `releaseTimeNs` versus the frame's own PTS. */
  schedulingUs: number
  /** Frame-available time minus scheduled release time. */
  deliveryUs: number
  /** UI consumption time minus frame-available time. */
  consumptionUs: number
  /** Media position extrapolated to UI consumption versus PTS. */
  displayUs: number
  /** How stale the anchor was, so bias can be correlated with it. */
  anchorAgeUs: number
  sampleId: number
}

/**
 * How many per-frame samples are buffered before the host drains them.
 *
 * At 30 fps a 4 Hz host loop must collect eight per pass; 512 leaves room for a
 * host that stalls without losing the window it was measuring.
 */
const OFFSET_RING = 512

/**
 * The native surface this hook drives, as seen from the UI runtime.
 *
 * A `jsi::HostObject` published by an adapter. Deliberately structural rather
 * than an imported Android type: nothing platform-specific reaches Pictor's
 * public API.
 *
 * @experimental
 */
export interface ExternalTextureSurface {
  /** The GL texture backing the `SurfaceTexture`. Constant for its lifetime. */
  textureId(): number
  /**
   * Consume the newest frame, if there is one.
   *
   * Returns its presentation timestamp in microseconds, or a negative number
   * when nothing has arrived. Calls `updateTexImage`, so it must only be
   * invoked on the runtime whose GL context owns the texture.
   */
  update(): number
  /** The `SurfaceTexture` transform, as four affine components. */
  sx(): number
  sy(): number
  /** Off-diagonal terms m[1] and m[4]: where a rotation lives. */
  rx(): number
  ry(): number
  tx(): number
  ty(): number
  /**
   * One field of the canonical sample for the frame just consumed.
   *
   * Indices are [SampleField]. There is deliberately no second calculation
   * anywhere: the readout and the percentiles read these same numbers, matched
   * by [SampleField.Id], because two views of one quantity disagreeing by
   * 22 ms is how a measurement bug hid once already.
   */
  field(index: number): number
  /**
   * Whether a frame is waiting, from the producer's own counters.
   *
   * Asked on every tick rather than mirrored into a JS value: a mirror is a
   * copy, a copy is stale between updates, and a consumer acting on its own
   * idea of availability instead of the producer's is precisely the failure
   * this replaced. Optional so an older adapter still runs.
   */
  pending?(): boolean
  /** The generation the pending counters are keeping for. */
  pendingGeneration?(): number
  /** Frames outstanding, from the producer's own counters. */
  pendingDepth?(): number
  /**
   * When the pending frame was asked to be presented, in `System.nanoTime()`.
   *
   * 0 when nothing is pending or the producer did not schedule one. Honouring
   * it is what stops the picture running ahead of the sound: the latch used to
   * happen the instant a buffer was queued, which measured about 34 ms before
   * the time Media3 asked for.
   */
  pendingDueNs?(): number
  /**
   * Pending-ness, depth and generation as one packed reading.
   *
   * Depth in the high bits, generation in the middle, pending in the low bit.
   * Three separate calls are three separate instants, and a frame arriving
   * between two of them is what produced a disagreement where none existed.
   */
  pendingSnapshot?(): number
  /** Who this object is, and who it is talking to. */
  identity?(): {
    /** This host object. May differ between runtimes; a clone is harmless. */
    facadeId: number
    /** The state the façade resolves through. Must match across runtimes. */
    backingId: number
    /** Host objects constructed, ever. Above one means a second factory call. */
    factoryCount: number
    /** Monotonic stamp of the last mutation, so two readers can be ordered. */
    mutationSeq: number
    mutationThread: number
    readThread: number
    surfaceId: number
    controllerId: number
    pendingId: number
    generation: number
  }
}

/** @experimental */
export interface ExternalTextureOptions {
  /** The decoded frame's dimensions. */
  width: number
  height: number
  /** The rectangle it is drawn into. Defaults to the frame's own size. */
  displayWidth?: number
  displayHeight?: number
  enabled?: boolean
  /**
   * Read each frame's marker band back out of the pixels.
   *
   * Diagnostics only, and it stalls: `readPixels` on a GPU-backed image waits
   * for the draw that produced it. No timing result may be taken from a run
   * with this on, and it must stay off in anything but the spike.
   */
  markerProbe?: boolean
  /**
   * The source's frame count, for rendering parity.
   *
   * Only the marker fixture has one that means anything, so it defaults to
   * zero and parity is simply not measured. @see markerParity
   */
  markerSourceFrames?: number
  /**
   * Hold each frame in owned GPU storage until its intended presentation time.
   *
   * Costs two RGBA8 surfaces at `width` x `height`, allocated once. Off by
   * default: without it the consumer shows a frame as soon as it is acquired,
   * which measured about 34 ms ahead of the time Media3 asked for.
   */
  retainPresentation?: boolean
  /**
   * The live surface generation, from `useVideoSurface`.
   *
   * Not a boolean, and not optional in practice: the frame loop must stop when
   * there is no surface and start again when one arrives, and a generation is
   * the only thing that expresses both. Omitting it leaves the loop gated on
   * `surface` alone, which is the pre-generation behaviour.
   */
  surfaceGeneration?: number
}

/** @experimental */
export interface ExternalTextureFrame {
  /** The image to draw. One object for the surface's whole life. */
  image: SharedValue<SkImage | null>
  /** Crop and orientation, ready for a Skia `Group`. */
  transform: SharedValue<TextureTransformList>
  /** Presentation time of the newest frame consumed, in microseconds. */
  timestampUs: SharedValue<number>
  /**
   * Which playlist window the newest frame came from. `-1` before any latch.
   *
   * Read from the frame's own sample rather than from player state, because
   * state is published on a timer and a seam is precisely where a frame and a
   * timer-sampled window index disagree.
   */
  windowIndex: SharedValue<number>
  /** Frames taken. Diagnostics; never read per frame by JS. */
  frames: SharedValue<number>
  /**
   * Every frame's timings, as a ring the host drains.
   *
   * Per frame rather than per JS tick: sampling a per-frame quantity at 4 Hz
   * sees one frame in seven and understates the tail, which is where the
   * interesting behaviour is. Diagnostics only — the render path never reads
   * it back.
   */
  timings: SharedValue<FrameTimings[]>
  writes: SharedValue<number>
  /** The newest sample, for a readout. The same object the ring received. */
  latest: SharedValue<FrameTimings | null>
  generation: SharedValue<number>
  /**
   * UI display-frame callbacks entered. The consumer's own heartbeat.
   *
   * Separate from {@link ExternalTextureFrame.frames}, which counts only the
   * ticks that found something. The difference is the whole diagnosis: ticks
   * flat with frames arriving means the consumer died; ticks rising with nothing
   * arriving means the producer or the listener did. One number cannot say
   * which, and from the outside both are "the preview is black".
   */
  displayTicks: SharedValue<number>
  /**
   * Ticks that ran without attempting a latch, and why.
   *
   * One generic idle count cannot distinguish "nothing has arrived" from "a
   * frame is waiting for a generation I am not asking about", and those need
   * completely different fixes. Split so a screen recording can say which.
   */
  idleTicks: SharedValue<number>
  /** Idle because the producer reports nothing waiting. The normal case. */
  idleNoPending: SharedValue<number>
  /**
   * Idle because a frame is pending for a *different* generation.
   *
   * Should be zero. Non-zero means the consumer and the producer disagree about
   * which surface is live — a frame is waiting and nobody will ever take it.
   */
  idleGenerationMismatch: SharedValue<number>
  /** Ticks entered while the host had switched the texture off. */
  idleInactive: SharedValue<number>
  /** Ticks entered with no surface object at all. */
  idleNoSurface: SharedValue<number>
  /**
   * Latches attempted.
   *
   * The invariant: while active, a tick that sees `pending` true must increment
   * exactly this and never a generic idle. Asserted by comparing it to the
   * adapter's own `updatesAttempted`, which counts the far side of the same
   * call.
   */
  latchAttempted: SharedValue<number>
  /**
   * The tick accounting, as one consistent reading.
   *
   * Three separate `.value` reads let a tick land between them, so the sum
   * disagreed with itself and the invariant reported broken for a loop that was
   * correct. Written as a single assignment from inside the worklet.
   */
  accounting: SharedValue<TickAccounting>
  /**
   * Identity, recorded from inside the worklet.
   *
   * Sampling this from JS would only prove what JS can see; the question is
   * which object *the callback* is holding, and only the callback can answer.
   */
  observedSurfaceId: SharedValue<number>
  /** The backing state the worklet resolved through. Must equal the JS reading. */
  observedBackingId: SharedValue<number>
  /** Host objects constructed. Above one is a second factory call. */
  observedFactoryCount: SharedValue<number>
  observedMutationSeq: SharedValue<number>
  observedMutationThread: SharedValue<number>
  observedReadThread: SharedValue<number>
  observedControllerId: SharedValue<number>
  observedPendingId: SharedValue<number>
  observedGeneration: SharedValue<number>
  /**
   * Ticks where the producer had a frame for the consumer's generation and the
   * consumer's own query said otherwise.
   *
   * Must be zero. Non-zero is the two halves holding different objects — which
   * no count of ticks or idles can reveal, because a stale object answers every
   * question consistently and wrongly.
   */
  disagreements: SharedValue<number>
  /**
   * A diagnostics-only acquisition, requested from outside and taken here.
   *
   * Raise `probeRequests` above `probeTakes` and the next idle tick attempts
   * one `update()` on the owning thread, leaving the texture timestamp in
   * `probeStamp` (negative when nothing was acquired). One-shot: it is spent by
   * the take, so it can diagnose a stall but can never become a periodic
   * re-latch that hides one.
   */
  probeRequests: SharedValue<number>
  probeTakes: SharedValue<number>
  probeStamp: SharedValue<number>
  /** Ticks that declined to latch because the frame was not due yet. */
  heldForSchedule: SharedValue<number>
  /** Due times too far ahead to be believed. Latched anyway, and counted. */
  scheduleRejected: SharedValue<number>
  /**
   * The frame composition should draw when retention is on.
   *
   * Null while retention is off or before the first promotion, and the caller
   * falls back to the external texture's own image.
   */
  retainedImage: SharedValue<SkImage | null>
  /**
   * Surfaces and images the ring still holds.
   *
   * A teardown gate reads this rather than inferring from graphics memory,
   * which settles on its own schedule and cannot say whose bytes they were.
   */
  ringLive: SharedValue<{ surfaces: number; images: number }>
  /**
   * What the surface pool holds and what it has refused.
   *
   * Published rather than exported: the pool is internal to this package, and a
   * diagnostic that needed it should not have to widen the public surface. It
   * is how a device run can show whether the context-invalidation signal
   * matches the real lifecycle — `returnedStale` and `invalidated` rise when a
   * context ends, and `surfaces` must be zero across a background.
   */
  poolLive: SharedValue<{
    surfaces: number
    idlePooledBytes: number
    leasedBytes: number
    invalidated: number
    returnedStale: number
    returnedWhileReferenced: number
    epoch: number
    contextToken: string
  }>
  /** One record per submission to composition. @see SubmissionRecord */
  submissions: SharedValue<SubmissionRecord[]>
  submissionWrites: SharedValue<number>
  ringOverflows: SharedValue<number>
  /** The most slots occupied at once. Judged, never assumed to be the cap. */
  ringPeak: SharedValue<number>
  ringOccupancy: SharedValue<number>
  /** Bytes actually allocated for owned storage. Two surfaces, or zero. */
  retainedBytes: SharedValue<number>
  retainedCopies: SharedValue<number>
  /** The most recent blit, in nanoseconds. */
  retainedCopyNs: SharedValue<number>
  /** Frames copied but replaced before they were ever due. */
  retainedSkipped: SharedValue<number>
  /** Times Skia refused the owned surfaces. */
  retainedFailures: SharedValue<number>
  /** Times the loop has been armed. Rises once per foreground. */
  arms: SharedValue<number>
}

/**
 * Draw an Android `SurfaceTexture` through one persistent `SkImage`.
 *
 * **This hook exists so its worklet is compiled here.** A worklet-marked
 * function imported across a package boundary is not linked at the call site
 * and fails at runtime with "undefined is not a function", so a consumer that
 * reached for `textureTransform` directly would have to copy the arithmetic —
 * and a copy is a second implementation of a rule that took a device to
 * establish. Everything that must run in a worklet stays inside this package
 * and is reached through this hook.
 *
 * Nothing is imported per frame: `MakeImageFromNativeTextureUnstable` rebinds
 * the same host object through its `outputImage` argument, which is what keeps
 * EGL memory flat across a whole session.
 *
 * ## Draw it on an opaque canvas
 *
 * The `<Canvas>` showing this texture should be **opaque**. A transparent Skia
 * canvas is backed by a TextureView, and RNSkia then calls `updateTexImage` on
 * that TextureView's own `SurfaceTexture` once per rendered frame, from a thread
 * where it is not attached — it throws, RNSkia catches and logs it, and the rate
 * follows the video's frame rate. Measured on a Pixel 7: 289 exceptions in 15 s,
 * 468 HWUI composites where an opaque canvas needs 138, and 0.43% janky frames
 * against 0.00%.
 *
 * It is also the cheaper arrangement: a transparent TextureView makes HWUI
 * composite once per video frame, and an opaque one does not.
 *
 * **Overlays belong inside the Skia composition, not on top of the canvas.**
 * Text, stickers and controls drawn as React Native views over a transparent
 * canvas would reintroduce exactly this, so they are drawn in the same
 * `<Canvas>` as the video — which is also what keeps preview and export the
 * same render path.
 *
 * @experimental
 */
export function useExternalTexture(
  surface: ExternalTextureSurface | undefined,
  options: ExternalTextureOptions,
): ExternalTextureFrame {
  const {
    width,
    height,
    enabled = true,
    retainPresentation = false,
    markerProbe = false,
    markerSourceFrames = 0,
  } = options
  const surfaceGeneration = options.surfaceGeneration ?? (surface ? 1 : 0)
  // The crop is expressed against whatever rectangle the image is drawn into,
  // so the destination extent has to be known here.
  const displayWidth = options.displayWidth ?? width
  const displayHeight = options.displayHeight ?? height
  const image = useSharedValue<SkImage | null>(null)
  const timestampUs = useSharedValue(-1)
  const windowIndex = useSharedValue(-1)
  const frames = useSharedValue(0)
  const timings = useSharedValue<FrameTimings[]>([])
  const writes = useSharedValue(0)
  const latest = useSharedValue<FrameTimings | null>(null)
  const generation = useSharedValue(0)
  const displayTicks = useSharedValue(0)
  const idleTicks = useSharedValue(0)
  const idleNoPending = useSharedValue(0)
  const idleGenerationMismatch = useSharedValue(0)
  const idleInactive = useSharedValue(0)
  const idleNoSurface = useSharedValue(0)
  const latchAttempted = useSharedValue(0)
  const accounting = useSharedValue<TickAccounting>(emptyTickAccounting())
  const arms = useSharedValue(0)
  const observedSurfaceId = useSharedValue(0)
  const observedBackingId = useSharedValue(0)
  const observedFactoryCount = useSharedValue(0)
  const observedMutationSeq = useSharedValue(0)
  const observedMutationThread = useSharedValue(0)
  const observedReadThread = useSharedValue(0)
  const observedControllerId = useSharedValue(0)
  const observedPendingId = useSharedValue(0)
  const observedGeneration = useSharedValue(0)
  const disagreements = useSharedValue(0)

  /**
   * The slot, captured once.
   *
   * `surface` is a **stable native slot**, not a surface: one host object,
   * installed before anything captures it, whose C++ target is filled in place
   * by `create` and cleared by retirement. So capturing it is correct — every
   * call resolves through whatever the slot points at now.
   *
   * That is why this is a plain capture and not an indirection of its own. The
   * previous shape passed a *replaceable* object, which is undefined on the
   * first render because `create` needs Skia's GL context current and that is
   * not true until a canvas has drawn. The callback kept that undefined for
   * life; re-arming changed nothing, because a stopped loop and a running loop
   * holding nothing behave identically, and `try + idle == disp` held perfectly
   * while nothing was ever consumed.
   *
   * Held in a ref so a re-render cannot swap it: the slot is installed once and
   * the first one seen is the only one there will be.
   */
  const slotRef = useRef<ExternalTextureSurface | undefined>(undefined)
  if (!slotRef.current && surface) slotRef.current = surface
  const slot = slotRef.current
  const rx = useSharedValue(0)
  const ry = useSharedValue(0)
  const sx = useSharedValue(1)
  const sy = useSharedValue(1)
  const tx = useSharedValue(0)
  const ty = useSharedValue(0)

  /**
   * A single acquisition, asked for from outside, taken on the owning thread.
   *
   * At a freeze the question is which side of the boundary is broken, and it
   * has exactly one decisive test: try to acquire. If a buffer is sitting there
   * and comes back with a newer timestamp, the frame was queued and its
   * notification or its bookkeeping was lost. If nothing comes back, the frame
   * was never queued and the fault is upstream of the surface.
   *
   * It runs *inside the frame callback*, through the same `update()` the latch
   * uses, so it holds the same GL context on the same thread and cannot race
   * the owner — a probe called from JS would be a second consumer, and would
   * answer a question about a pipeline it had just changed.
   *
   * Diagnostics only, and one-shot by construction: `probeRequests` is compared
   * against `probeTakes`, so a request that is never renewed cannot become a
   * periodic re-latch that papers over the fault it was built to find.
   */
  /**
   * Owned GPU storage, so a frame can be acquired now and shown when due.
   *
   * Off unless the host asks: it costs two RGBA8 surfaces at the project
   * resolution, and without it the consumer behaves exactly as it did.
   */
  const retained = useSharedValue(emptyPresentationRing())
  const retainedImage = useSharedValue<SkImage | null>(null)
  const retainedBytes = useSharedValue(0)
  const retainedCopies = useSharedValue(0)
  const retainedCopyNs = useSharedValue(0)
  const retainedSkipped = useSharedValue(0)
  const retainedFailures = useSharedValue(0)
  const ringLive = useSharedValue({ surfaces: 0, images: 0 })
  const poolLive = useSharedValue({
    surfaces: 0,
    idlePooledBytes: 0,
    leasedBytes: 0,
    invalidated: 0,
    returnedStale: 0,
    returnedWhileReferenced: 0,
    epoch: 0,
    contextToken: '',
  })
  const ringOverflows = useSharedValue(0)
  const ringPeak = useSharedValue(0)
  const ringOccupancy = useSharedValue(0)
  const lastPtsUs = useSharedValue(-1)
  const lastIntervalUs = useSharedValue(33_333)
  const lastEpoch = useSharedValue(-1)
  /**
   * Submissions, so the picture can be scored where it is actually handed over.
   *
   * A ring rather than a callback: the composition tick must not call into JS,
   * and a gate reads thousands of these.
   */
  const submissions = useSharedValue<SubmissionRecord[]>(
    new Array(SUBMISSION_RING).fill(null) as unknown as SubmissionRecord[],
  )
  const submissionWrites = useSharedValue(0)

  /** Ticks that declined to latch because the frame was not due yet. */
  const heldForSchedule = useSharedValue(0)
  /** Due times too far ahead to be believed, latched anyway. */
  const scheduleRejected = useSharedValue(0)

  const probeRequests = useSharedValue(0)
  const probeTakes = useSharedValue(0)
  const probeStamp = useSharedValue(-2)

  const loop = useFrameCallback((frameInfo) => {
    'worklet'
    const retainOn = retainPresentation
    // Counted before anything can return: this is the heartbeat, and a
    // heartbeat that only ticks on success cannot show that it stopped.
    // The previous tick, now that it has run to completion through whichever
    // branch it took. Read here rather than by the overlay so the three numbers
    // describe one finished unit of work instead of a moment inside one.
    accounting.value = {
      displayTicks: displayTicks.value,
      latchAttempted: latchAttempted.value,
      idleTicks: idleTicks.value,
      unaccounted: unaccountedTicks({
        displayTicks: displayTicks.value,
        latchAttempted: latchAttempted.value,
        idleTicks: idleTicks.value,
        unaccounted: 0,
      }),
    }

    displayTicks.value += 1
    if (!enabled) {
      idleInactive.value += 1
      idleTicks.value += 1
      return
    }
    if (retainOn) {
      /*
        Promotion is asked on every tick, not only after an acquisition: a
        queued frame comes due on its own schedule, and waiting for the next
        arrival would hold it an extra frame.
      */
      const ring = retained.value
      /*
        The *frame* generation, which a seek bumps, not the surface's.

        They are different things and only one of them describes the frames in
        the queue: a seek leaves the surface alone and invalidates every frame
        in flight.
      */
      const epoch = lastEpoch.value
      if (promoteDue(ring, frameInfo.timestamp * 1e6, epoch)) {
        retainedImage.value = displayedImage(ring)
        /*
          Read from the picture being handed over, not from the slot's record.

          The slot says which frame it was filled with; this says which frame is
          in the storage composition will read. They must agree, and the only
          way to notice when they do not is to ask the picture.
        */
        const submittedMarker = readSubmittedMarker(ring, markerProbe, markerSourceFrames)
        /*
          One submission record per promotion.

          Written here because this is the instant composition begins consuming
          the frame — the boundary the application controls. Physical scanout
          happens later and is not observed anywhere in this process.
        */
        const records = submissions.value
        records[submissionWrites.value % SUBMISSION_RING] = {
          frameId: ring.displayedFrameId,
          epoch,
          ptsUs: ring.displayedPtsUs,
          intervalUs: ring.displayedIntervalUs,
          submittedNs: ring.displayedSubmittedNs,
          texturePtsUs: ring.displayedTexturePtsUs,
          slot: ring.displayedSlot,
          occupancy: occupancy(ring),
          acquiredMarker: ring.displayedMarker,
          submittedMarker: submittedMarker.index,
          markerFailure: submittedMarker.failure,
          levelDelta: submittedMarker.levelDelta,
          barDelta: submittedMarker.barDelta,
          acquiredNs: ring.displayedAcquiredNs,
          dueNs: ring.displayedDueNs,
          promotedNs: ring.displayedPromotedNs,
        }
        submissionWrites.value += 1
      }
    }
    // The slot, which is stable; emptiness is a *state* of it, not its absence.
    const live = slot
    if (!live) {
      idleNoSurface.value += 1
      idleTicks.value += 1
      return
    }

    // Recorded here, on the runtime that holds it. Identity is the only thing
    // that can show a consumer talking to a stale object: the values it reports
    // are consistent either way.
    if (live.identity) {
      const id = live.identity()
      observedSurfaceId.value = id.surfaceId
      observedBackingId.value = id.backingId
      observedFactoryCount.value = id.factoryCount
      observedMutationSeq.value = id.mutationSeq
      observedMutationThread.value = id.mutationThread
      observedReadThread.value = id.readThread
      observedControllerId.value = id.controllerId
      observedPendingId.value = id.pendingId
      observedGeneration.value = id.generation
    }

    // The invariant, made structural rather than asserted afterwards: ask the
    // producer whether a frame is waiting, and if it is, the only path out of
    // this tick is a latch attempt. There is deliberately no branch between the
    // question and the call — a tick that sees `pending` true cannot reach any
    // idle counter.
    if (live.pending || live.pendingSnapshot) {
      // One reading, so pending-ness and depth describe the same instant.
      let ready: boolean
      let depth: number
      let pendingFor: number
      if (live.pendingSnapshot) {
        const snapshot = live.pendingSnapshot()
        ready = (snapshot & 1) === 1
        pendingFor = (snapshot >>> 1) & 0xffff
        depth = Math.floor(snapshot / 4294967296)
      } else {
        ready = live.pending!()
        depth = live.pendingDepth ? live.pendingDepth() : 0
        pendingFor = live.pendingGeneration ? live.pendingGeneration() : 0
      }

      // The strengthened invariant, now over one snapshot rather than three
      // samples. A frame outstanding for the generation this consumer is asking
      // about must make its own query return true; if it does not, the two are
      // not looking at the same counters, and no tally of ticks and idles would
      // ever say so.
      if (!ready && depth > 0 && pendingFor === surfaceGeneration) {
        disagreements.value += 1
      }

      if (!ready) {
        // Nothing waiting. Distinguished from "waiting for someone else"
        // below, because those need different fixes.
        if (pendingFor > 0 && pendingFor !== surfaceGeneration) {
          idleGenerationMismatch.value += 1
        } else {
          idleNoPending.value += 1
        }
        idleTicks.value += 1
        // The one place the probe can answer anything: the consumer has just
        // concluded there is nothing to take. Whether that is true is the
        // question, and `update()` is the only thing that can settle it.
        if (probeRequests.value > probeTakes.value) {
          probeTakes.value += 1
          probeStamp.value = live.update()
        }
        return
      }
      /*
        Honour the time the frame was asked to be presented at.

        `releaseOutputBuffer(index, releaseTimeNs)` queues the buffer at once
        with a desired present time in the future; nothing downstream was
        enforcing it, so this latched immediately and Skia drew it on the next
        pass — about 34 ms early, measured. Holding the latch until the frame
        is due is the only place this process can enforce that schedule, and it
        is what makes the picture and the sound describe the same instant.

        Deliberately not a fixed delay: the wait is against the producer's own
        timestamp, so a frame that is already due is latched immediately and one
        that never becomes due cannot exist.
      */
      const nowNs = frameInfo.timestamp * 1e6
      /*
        The schedule comes from the transport, never from a gap.

        A due time of zero means "latch now", and the producer returns zero
        whenever it is not in continuous playback — which is the whole of the
        first-frame readiness path. Inferring that from a gap between callbacks
        was wrong in both directions: a clip seam produces a gap while playback
        is continuous, so pacing disengaged exactly where it was needed, and a
        slow first frame looked like a stream.
      */
      /*
        With owned storage the acquisition is never deferred.

        Deferring was what dropped frames: the metadata deque coalesces when
        something is already pending, so a held frame loses its record and
        `updateTexImage` takes the newer buffer anyway. Retention moves the
        waiting to *after* the copy, where nothing can overwrite it.
      */
      if (!retainOn && live.pendingDueNs) {
        const decision = pacingDecision(live.pendingDueNs(), nowNs, depth)
        if (decision.rejectedSchedule) scheduleRejected.value += 1
        if (!decision.latch) {
          // Deferred, not blocked: the next frame callback asks again.
          heldForSchedule.value += 1
          idleTicks.value += 1
          return
        }
      }
      latchAttempted.value += 1
    }

    const stamp = live.update()
    if (stamp < 0) {
      // A latch that was attempted and did not take. Counted as an attempt
      // above, never as idle: `updateTexImage` returns quietly when the context
      // is not current, and the frame is still pending for the next tick.
      if (!live.pending) {
        idleNoPending.value += 1
        idleTicks.value += 1
      }
      return
    }

    // Rebind, never re-import. The fifth argument hands the factory the image
    // it should update in place.
    const existing = image.value
    image.value = Skia.Image.MakeImageFromNativeTextureUnstable(
      externalTextureInfo(live.textureId()),
      width,
      height,
      false,
      existing ?? undefined,
    )
    // Every number below comes from the one canonical sample. Nothing is
    // recomputed, so a readout cannot disagree with a percentile.
    const pts = live.field(SampleField.PtsUs)
    const releaseNs = live.field(SampleField.ReleaseNs)

    /*
      Copy out now, show it when it is due.

      The pixels have to leave the external texture immediately — the next
      acquisition overwrites them — so the wait happens in owned storage, where
      nothing can. The frame currently on screen lives in the other surface and
      survives untouched until this one's turn.
    */
    if (retainOn) {
      const ring = retained.value
      const fresh = image.value
      // Choreographer's frame time and `System.nanoTime()` share a base.
      const atNs = frameInfo.timestamp * 1e6
      const frameGeneration = live.field(SampleField.Generation)
      /*
        Which context the pool may keep surfaces for, stated conservatively.

        The token cannot be derived from the GL context itself. Skia owns that
        context and exposes no identity for it — `updateTexImage` and every
        allocation happen on its thread, behind `getNativeTextureUnstable` —
        so there is nothing to ask. Surface generation is *not* that identity
        either: a new presentation surface may share a context, and a context
        may in principle be lost without the surface changing.

        So the contract is closed from the other side. The pool keeps surfaces
        only while this hook is running, foregrounded, on an unchanged
        presentation surface; anything else empties it, and an empty token
        refuses to lease at all. Backgrounding is when a context is actually
        destroyed on this platform, and it is also exactly when reallocating
        costs nothing.

        Over-invalidation is the deliberate side of this: a new surface that
        shared a context throws away four reusable allocations. Under-
        invalidation is what remains — a driver-level context loss with the
        app foregrounded and the surface unchanged — and it is not detectable
        here. That is a tracked gap, not a closed one.

        Declared here, while the loop is running; emptied from the effect below
        when the app leaves the foreground, which is the transition the loop
        itself does not survive to observe.
      */
      setPoolContext(`surface-${surfaceGeneration}`)
      if (frameGeneration !== lastEpoch.value) {
        // A seek happened. What is queued describes a position nobody is at,
        // and the cadence estimate belongs to the position being left.
        invalidateQueued(ring, frameGeneration)
        lastEpoch.value = frameGeneration
        lastPtsUs.value = -1
      }
      if (fresh !== null && ensureRing(ring, width, height)) {
        /*
          A frame's interval is the gap to the next one, so it is only known in
          arrears. The previous gap is the best estimate available at
          acquisition, and it is exactly right whenever the cadence is steady —
          which is what the 1x and 0.5x cases are asking about.
        */
        const intervalUs = lastPtsUs.value >= 0 && pts > lastPtsUs.value
          ? pts - lastPtsUs.value
          : lastIntervalUs.value
        if (intervalUs > 0) lastIntervalUs.value = intervalUs
        lastPtsUs.value = pts

        acquireIntoRing(ring, fresh, {
          frameId: live.field(SampleField.Id),
          epoch: frameGeneration,
          ptsUs: pts,
          intervalUs,
          dueNs: releaseNs,
          // What the texture said it held, from the identity check at the latch.
          texturePtsUs: live.field(SampleField.TexturePtsUs),
          acquiredNs: atNs,
        }, markerProbe, markerSourceFrames)
        ringLive.value = liveRingResources(ring)
        const pool = poolStatus()
        poolLive.value = {
          surfaces: pool.surfaces,
          idlePooledBytes: pool.idlePooledBytes,
          leasedBytes: pool.leasedBytes,
          invalidated: pool.invalidated,
          returnedStale: pool.returnedStale,
          returnedWhileReferenced: pool.returnedWhileReferenced,
          epoch: pool.epoch,
          contextToken: pool.contextToken,
        }
        ringOverflows.value = ring.overflows
        ringPeak.value = ring.peakOccupancy
        ringOccupancy.value = occupancy(ring)
        retainedBytes.value = ring.surfaceBytes
        retainedCopies.value = ring.copies
        retainedCopyNs.value = ring.lastCopyNs
        retainedSkipped.value = ring.droppedOverflow + ring.droppedLate + ring.droppedEpoch
      } else if (fresh !== null) {
        // Skia refused the surfaces. Counted, and the external texture is used
        // directly — which is the behaviour without any of this.
        retainedFailures.value += 1
        retainedImage.value = fresh
      }
    }
    const availableNs = live.field(SampleField.AvailableNs)
    const consumedNs = live.field(SampleField.ConsumedNs)
    const sample: FrameTimings = {
      sampleId: live.field(SampleField.Id),
      schedulingUs: pts - live.field(SampleField.PositionAtReleaseUs),
      deliveryUs: (availableNs - releaseNs) / 1000,
      consumptionUs: (consumedNs - availableNs) / 1000,
      displayUs: pts - live.field(SampleField.PositionAtConsumptionUs),
      anchorAgeUs: live.field(SampleField.AnchorAgeNs) / 1000,
    }
    const ring = timings.value
    ring[writes.value % OFFSET_RING] = sample
    writes.value += 1
    latest.value = sample
    generation.value = live.field(SampleField.Generation)

    sx.value = live.sx()
    sy.value = live.sy()
    tx.value = live.tx()
    ty.value = live.ty()
    // Read every latched frame, not once: a source change can alter the
    // transform — a playlist that moves from an upright clip to a rotated one
    // changes it mid-stream, and a cached transform would keep the old one.
    rx.value = live.rx()
    ry.value = live.ry()
    timestampUs.value = stamp
    windowIndex.value = live.field(SampleField.WindowIndex)
    frames.value += 1
    // Started stopped and armed by the effect below, which is what makes the
    // loop level-triggered rather than a one-shot at mount.
  }, false)

  /*
    Owned surfaces are given back explicitly on unmount.

    Four project-resolution surfaces is 33 MB; leaving them to be collected
    whenever Skia gets round to it makes a repeated mount/unmount look like a
    leak, and makes a real one invisible.
  */
  useEffect(
    () => () => {
      runOnUI(
        (ring: SharedValue<PresentationRing>, shown: SharedValue<SkImage | null>) => {
          'worklet'
          /*
            The displayed reference goes first.

            It points at a slot's image, and disposing the slot underneath a
            live reference leaves a handle to freed GPU storage — which is
            worse than the leak it is fixing.
          */
          shown.value = null
          releaseRing(ring.value)
        },
      )(retained, retainedImage)
    },
    [retained],
  )

  /**
   * The app's own foreground state.
   *
   * Read here rather than taken as a prop: the loop's lifecycle is the
   * consumer's, and a host that had to forward this would eventually not.
   */
  const [foreground, setForeground] = useState(AppState.currentState === 'active')
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (status: AppStateStatus) =>
      setForeground(status === 'active'),
    )
    return () => subscription.remove()
  }, [])

  /*
    Nothing survives the background.

    Backgrounding is when a graphics context is actually destroyed on this
    platform, and the frame loop is disarmed across it — so the loop cannot
    empty the pool itself, because by the time it would notice it is not
    running. Emptied from here instead, on the runtime that owns the pool.

    An empty token also refuses to lease, so the first frames after a return
    allocate fresh. That is the cost of the contract and it is charged at the
    one moment nobody is watching a frame rate.
  */
  useEffect(() => {
    if (foreground) return
    runOnUI(() => {
      'worklet'
      setPoolContext('')
    })()
  }, [foreground])

  /**
   * Arm or disarm, from the conditions as they are now.
   *
   * `useFrameCallback(fn, true)` starts the loop once at mount and nothing ever
   * restarts it. Backgrounding for the system picker stops the UI runtime's
   * rendering, and on return the callback stayed stopped: Media3 played,
   * `onFrameAvailable` fired, and nothing consumed any of it — no error, no
   * exception, a black preview and climbing producer counters.
   *
   * `setActive` is idempotent, so re-evaluating on every relevant change costs a
   * comparison and cannot double-arm.
   */
  useEffect(() => {
    const run = frameLoopShouldRun({
      foreground,
      // The hook only exists while the canvas that uses it is mounted.
      mounted: true,
      surfaceGeneration,
      enabled,
    })
    if (run) arms.value += 1
    // Transitions only: this is re-evaluated on every relevant change, and the
    // two that matter would be lost among the no-ops.
    if (noteFrameLoopDecision(run, { foreground, mounted: true, surfaceGeneration, enabled })) {
      console.log(
        'FRAMELOOP ' +
          JSON.stringify({ run, foreground, surfaceGeneration, enabled }),
      )
    }
    loop.setActive(run)
    return () => loop.setActive(false)
  }, [loop, foreground, surfaceGeneration, enabled, arms])

  const transform = useDerivedValue(() => {
    // The full affine, including the off-diagonal terms a rotation lives in.
    // Rebuilt from scalars rather than an array accessor so the render path
    // allocates nothing.
    const matrix = [
      sx.value, rx.value, 0, 0,
      ry.value, sy.value, 0, 0,
      0, 0, 1, 0,
      tx.value, ty.value, 0, 1,
    ]
    const mapping = decodeTextureMatrix(matrix)
    // No frame latched yet: draw the identity rather than a collapsed quad.
    if (!mapping) return []
    return textureTransformFor(mapping, displayWidth, displayHeight)
  })

  return {
    image,
    transform,
    timestampUs,
    windowIndex,
    frames,
    timings,
    writes,
    latest,
    generation,
    displayTicks,
    idleTicks,
    idleNoPending,
    idleGenerationMismatch,
    idleInactive,
    idleNoSurface,
    latchAttempted,
    accounting,
    arms,
    observedSurfaceId,
    observedBackingId,
    observedFactoryCount,
    observedMutationSeq,
    observedMutationThread,
    observedReadThread,
    observedControllerId,
    observedPendingId,
    observedGeneration,
    disagreements,
    probeRequests,
    probeTakes,
    probeStamp,
    heldForSchedule,
    scheduleRejected,
    retainedImage,
    ringLive,
    poolLive,
    submissions,
    submissionWrites,
    ringOverflows,
    ringPeak,
    ringOccupancy,
    retainedBytes,
    retainedCopies,
    retainedCopyNs,
    retainedSkipped,
    retainedFailures,
  }
}
