import { type NativeFrame } from './presentation'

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
export interface SkiaImageFactory<T> {
  Image: { MakeImageFromNativeBuffer(pointer: bigint): T }
}

/** What an `SkImage` must offer for a frame to cross into the render context. */
export interface CrossContextImage {
  dispose(): void
  makeNonTextureImage(): this
}

/**
 * Borrowed buffer → drawable `SkImage`.
 *
 * The `makeNonTextureImage()` step is **not** an optimisation to be removed.
 * `MakeImageFromNativeBuffer` returns a GPU-backed image bound to the context
 * of the thread that created it; called from JS, that is not the context the
 * display Canvas renders in, and the result draws **nothing at all** — no
 * error, no warning, an entirely black canvas. Skia's own `useVideo` does the
 * same conversion on Android for the same reason.
 *
 * Isolated on a Pixel 7 by elimination: a `<Rect>` drew, a CPU raster image
 * drew, and both GPU-backed images — this one and an offscreen-surface
 * snapshot — did not.
 *
 * The copy is a real per-frame cost. It is also what makes the returned image
 * independent of the frame's lease, so a caller may release the buffer as soon
 * as this returns.
 */
export function frameToImage<T extends CrossContextImage>(
  skia: SkiaImageFactory<T>,
  frame: NativeFrame,
): T {
  const texture = skia.Image.MakeImageFromNativeBuffer(frame.pointer)
  const drawable = texture.makeNonTextureImage()
  texture.dispose()
  return drawable
}
