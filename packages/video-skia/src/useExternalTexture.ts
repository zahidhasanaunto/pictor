import { Skia, type SkImage } from '@shopify/react-native-skia'
import {
  useDerivedValue,
  useFrameCallback,
  useSharedValue,
  type SharedValue,
} from 'react-native-reanimated'
import { externalTextureInfo, textureTransform, type TextureTransform } from './externalTexture'

/**
 * How many per-frame offsets are buffered before the host drains them.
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
   * Fields of the sample paired with the frame just consumed.
   *
   * `positionUs` is the player's position at the instant that frame's metadata
   * arrived — the same instant, not a later cross-thread read — so
   * `pts - position` is a synchronisation offset with no instrument in it.
   */
  positionUs(): number
  generation(): number
  latencyUs(): number
  flags(): number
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
   * Every frame's synchronisation offset, as a ring the host drains.
   *
   * Per frame rather than per JS tick: sampling a per-frame quantity at 4 Hz
   * sees one frame in seven and understates the tail, which is exactly where
   * the interesting behaviour is. Diagnostics only — nothing on the render path
   * reads it.
   */
  offsets: SharedValue<number[]>
  offsetWrites: SharedValue<number>
  /** State bits of the paired sample: 1 playing, 2 buffering, 4 discontinuity. */
  flags: SharedValue<number>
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
  const offsets = useSharedValue<number[]>(new Array(OFFSET_RING).fill(0))
  const offsetWrites = useSharedValue(0)
  const flags = useSharedValue(0)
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
    // From the one sample paired with this frame: no second read, no skew.
    const position = surface.positionUs()
    const ring = offsets.value
    ring[offsetWrites.value % OFFSET_RING] = stamp - position
    offsetWrites.value += 1
    flags.value = surface.flags()
    generation.value = surface.generation()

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

  return { image, transform, timestampUs, frames, offsets, offsetWrites, flags, generation }
}
