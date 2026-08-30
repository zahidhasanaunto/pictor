import { Skia, type SkImage } from '@shopify/react-native-skia'
import {
  useDerivedValue,
  useFrameCallback,
  useSharedValue,
  type SharedValue,
} from 'react-native-reanimated'
import { externalTextureInfo, textureTransform, type TextureTransform } from './externalTexture'

/**
 * Fields of the canonical per-frame sample. Mirrors `FrameClock.Field`.
 *
 * @experimental
 */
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
}

/** @experimental */
export interface ExternalTextureFrame {
  /** The image to draw. One object for the surface's whole life. */
  image: SharedValue<SkImage | null>
  /** Crop and orientation, ready for a Skia `Group`. */
  transform: SharedValue<TextureTransform>
  /** Presentation time of the newest frame consumed, in microseconds. */
  timestampUs: SharedValue<number>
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
 * @experimental
 */
export function useExternalTexture(
  surface: ExternalTextureSurface | undefined,
  options: ExternalTextureOptions,
): ExternalTextureFrame {
  const { width, height, enabled = true } = options
  // The crop is expressed against whatever rectangle the image is drawn into,
  // so the destination extent has to be known here.
  const displayWidth = options.displayWidth ?? width
  const displayHeight = options.displayHeight ?? height
  const image = useSharedValue<SkImage | null>(null)
  const timestampUs = useSharedValue(-1)
  const frames = useSharedValue(0)
  const timings = useSharedValue<FrameTimings[]>([])
  const writes = useSharedValue(0)
  const latest = useSharedValue<FrameTimings | null>(null)
  const generation = useSharedValue(0)
  const sx = useSharedValue(1)
  const sy = useSharedValue(1)
  const tx = useSharedValue(0)
  const ty = useSharedValue(0)

  useFrameCallback(() => {
    'worklet'
    if (!enabled || !surface) return
    const stamp = surface.update()
    if (stamp < 0) return // nothing new; hold what is shown

    // Rebind, never re-import. The fifth argument hands the factory the image
    // it should update in place.
    const existing = image.value
    image.value = Skia.Image.MakeImageFromNativeTextureUnstable(
      externalTextureInfo(surface.textureId()),
      width,
      height,
      false,
      existing ?? undefined,
    )
    // Every number below comes from the one canonical sample. Nothing is
    // recomputed, so a readout cannot disagree with a percentile.
    const pts = surface.field(SampleField.PtsUs)
    const releaseNs = surface.field(SampleField.ReleaseNs)
    const availableNs = surface.field(SampleField.AvailableNs)
    const consumedNs = surface.field(SampleField.ConsumedNs)
    const sample: FrameTimings = {
      sampleId: surface.field(SampleField.Id),
      schedulingUs: pts - surface.field(SampleField.PositionAtReleaseUs),
      deliveryUs: (availableNs - releaseNs) / 1000,
      consumptionUs: (consumedNs - availableNs) / 1000,
      displayUs: pts - surface.field(SampleField.PositionAtConsumptionUs),
      anchorAgeUs: surface.field(SampleField.AnchorAgeNs) / 1000,
    }
    const ring = timings.value
    ring[writes.value % OFFSET_RING] = sample
    writes.value += 1
    latest.value = sample
    generation.value = surface.field(SampleField.Generation)

    sx.value = surface.sx()
    sy.value = surface.sy()
    tx.value = surface.tx()
    ty.value = surface.ty()
    timestampUs.value = stamp
    frames.value += 1
  }, true)

  const transform = useDerivedValue(() =>
    textureTransform(
      [sx.value, 0, 0, 0, 0, sy.value, 0, 0, 0, 0, 1, 0, tx.value, ty.value, 0, 1],
      displayWidth,
      displayHeight,
    ),
  )

  return { image, transform, timestampUs, frames, timings, writes, latest, generation }
}
