import { type NativeFrame } from './frames'

/**
 * Borrowed buffer → `SkImage`.
 *
 * The whole seam this adapter was designed around, in five lines:
 * `Skia.Image.MakeImageFromNativeBuffer` takes an `AHardwareBuffer*` as a
 * BigInt, so a frame we decoded natively draws through exactly the same
 * composition path as every other layer. No fork, no patch, no second renderer.
 *
 * Skia is an **optional peer**. This module is the only thing in the package
 * that touches it, so a host that wants frames without Skia simply never
 * imports here.
 *
 * **Lifetime.** The returned image borrows the frame's buffer, which the native
 * side still owns. Dispose the image, then release the frame — in that order,
 * and both before the next tick reuses the slot. Real composition, caching and
 * the single preview/export render path belong in `@pictor/video-skia`; this is
 * the minimum needed to prove the pipeline on device.
 *
 * @experimental
 */

/** The slice of Skia this needs. Structural, so no import is forced. */
export interface SkiaImageFactory {
  Image: { MakeImageFromNativeBuffer(pointer: bigint): { dispose(): void } }
}

export function frameToImage<T extends { dispose(): void }>(
  skia: { Image: { MakeImageFromNativeBuffer(pointer: bigint): T } },
  frame: NativeFrame,
): T {
  return skia.Image.MakeImageFromNativeBuffer(frame.pointer)
}
