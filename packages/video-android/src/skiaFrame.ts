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
 * **Must be called on the render thread.** `MakeImageFromNativeBuffer` returns
 * a GPU-backed image bound to the context of the thread that created it; called
 * from the JS thread it draws **nothing at all** — no error, no warning, an
 * entirely black canvas. Isolated on a Pixel 7 by elimination: a `<Rect>` drew,
 * a CPU raster image drew, and both GPU-backed images did not.
 *
 * An earlier revision worked around that with `makeNonTextureImage()`, copying
 * every frame out to the CPU. That is a full-resolution allocation per frame —
 * roughly 8 MB at 1080×1920, 240 MB/s at 30fps — and it drove the native heap
 * to 1.5 GB in sixty seconds until the process was killed. Called on the render
 * thread the copy is unnecessary, so there is none.
 *
 * **Lifetime.** The returned image references the frame's buffer directly.
 * Dispose the image *before* the frame's lease is released, and never release
 * the lease while the image may still be drawn — which is what the presentation
 * ring's retirement lag exists to guarantee.
 */
export function frameToImage<T extends CrossContextImage>(
  skia: SkiaImageFactory<T>,
  frame: NativeFrame,
): T {
  return skia.Image.MakeImageFromNativeBuffer(frame.pointer)
}
