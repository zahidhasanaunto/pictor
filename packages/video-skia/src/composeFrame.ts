import type { SkCanvas, SkImage, SkPaint } from '@shopify/react-native-skia'
import type { TextureTransformList } from './textureMatrix'

/**
 * One frame of a Pictor video project, drawn onto a canvas.
 *
 * **This is the single composition path**, in the sense invariant 1 means it:
 * preview and export call this function and differ only in the canvas they hand
 * it. It is the video counterpart of `renderDocument()`, and it exists before
 * any encoder does, because a composition extracted after an exporter is written
 * is a composition shaped by the exporter.
 *
 * ## Two things this signature refuses
 *
 * **No platform target.** It takes an `SkCanvas`, never an Android `Surface`.
 * Preview records into a picture's recording canvas; an exporter will draw into
 * one backed by an encoder. A `Surface` in this signature would make the
 * composition Android-only and push a platform detail through every caller of
 * a function whose entire job is to be the one place pixels are decided.
 *
 * **No mode.** There is no `'preview' | 'export'` parameter, and there must
 * never be one. The value of a single composition function is that there is
 * nothing to diverge; a mode flag reintroduces the divergence and hides it
 * inside the function that was supposed to prevent it. Output scale is
 * {@link VideoFrameRequest.width} and {@link VideoFrameRequest.height} — a
 * value, not a branch.
 *
 * ## Node-testable on purpose
 *
 * Nothing here imports a runtime value from `@shopify/react-native-skia`; the
 * two sampling constants are written out below for the same reason the GL
 * constants in `externalTexture.ts` are. That keeps the composition rules under
 * plain `vitest` rather than only under a device, and it keeps the module free
 * of a cross-package worklet import — a worklet-marked function imported across
 * a package boundary is not linked at the call site and fails at runtime with
 * "undefined is not a function".
 *
 * @experimental
 */

/**
 * `FilterMode.Linear`.
 *
 * Not a preference. It is what RNSkia's `<Image>` passes when no `sampling` prop
 * is given, and the preview this replaced gave none — so choosing anything else
 * would change the picture while claiming to preserve it.
 */
const FILTER_LINEAR = 1

/** `MipmapMode.None`. Likewise the declarative default. */
const MIPMAP_NONE = 0

/** Radians to degrees. `SkCanvas.rotate` takes degrees; the list carries radians. */
const DEGREES = 180 / Math.PI

/**
 * The picture for one instant, already resolved by the caller.
 *
 * Resolved rather than described: deciding *which* source is on screen at a
 * timeline instant is `layout()` and `timelineToSource()` in `@pictor/video-core`,
 * which are pure and tested in Node. This function draws what it is handed and
 * does not re-derive it, so the two cannot disagree.
 *
 * @experimental
 */
export interface VideoFrameSource {
  /**
   * The decoded picture. `null` before anything has been decoded.
   *
   * Null is drawn as nothing, never as a placeholder — a composition that
   * invents a frame is a composition an export would faithfully encode.
   */
  image: SkImage | null
  /**
   * Crop and orientation for this source, as a Skia transform list.
   *
   * For the Android preview this comes from the `SurfaceTexture` matrix via
   * `textureTransformFor`. A file-backed decode that needs no correction passes
   * an empty list, which draws the image unmodified.
   */
  transform: TextureTransformList
}

/**
 * Everything needed to compose one frame.
 *
 * @experimental
 */
export interface VideoFrameRequest {
  /**
   * The timeline instant being composed, in integer microseconds.
   *
   * Carried but **not yet read**: V3.1 composes exactly what preview composed,
   * which is one source frame. Its first consumer is V3.2, where overlay
   * selection and per-clip transform become time-dependent. It is in the
   * signature now so that adding them does not change it — a composition
   * function whose shape moves once export depends on it is the churn this
   * slice exists to avoid.
   */
  timeUs: number
  /** Output width in pixels. Preview passes the fitted rect; export the export size. */
  width: number
  /** Output height in pixels. */
  height: number
  /** The resolved source frame for {@link VideoFrameRequest.timeUs}. */
  source: VideoFrameSource
  /**
   * Paint for the source draw. Optional.
   *
   * Omitted, the draw uses the canvas default, which is what the declarative
   * preview did. V3.2's clip opacity is the first caller with a reason to pass
   * one.
   */
  paint?: SkPaint | null
}

/**
 * Apply a Skia transform list to a canvas, in array order.
 *
 * Equivalent to RNSkia's `processTransform(canvas, list)`, which builds the
 * product and `concat`s it: canvas transform calls post-concatenate onto the
 * CTM, so applying `T`, then `R`, then `S` in sequence yields `CTM · T · R · S`
 * — the same matrix `concat` would have applied in one call.
 *
 * Written out rather than imported so this module stays free of a runtime
 * dependency on RNSkia, and so the ordering rule is asserted in a Node test
 * instead of being inherited from a library and assumed.
 *
 * @experimental
 */
export function applyTransformList(canvas: SkCanvas, transform: TextureTransformList): void {
  'worklet'
  for (const step of transform) {
    if ('translateX' in step) canvas.translate(step.translateX, 0)
    else if ('translateY' in step) canvas.translate(0, step.translateY)
    else if ('rotate' in step) canvas.rotate(step.rotate * DEGREES, 0, 0)
    else if ('scaleX' in step) canvas.scale(step.scaleX, 1)
    else if ('scaleY' in step) canvas.scale(1, step.scaleY)
  }
}

/**
 * Draw one frame of the project onto `canvas`.
 *
 * Leaves the canvas matrix as it found it: the caller may be compositing this
 * into a larger scene, and a composition that leaks a transform is one that
 * works alone and fails in company.
 *
 * @experimental
 */
export function composeVideoFrame(canvas: SkCanvas, request: VideoFrameRequest): void {
  'worklet'
  const { width, height, source } = request
  // Nothing decoded yet, or a transform that decoded to nothing usable. Drawing
  // the identity here would stretch whatever the last frame was across the
  // output; drawing nothing leaves the canvas as the caller prepared it.
  if (!source.image) return
  if (source.transform.length === 0) return
  if (!(width > 0) || !(height > 0)) return

  const saved = canvas.save()
  applyTransformList(canvas, source.transform)
  // Source is the whole image and destination is the whole output, which is
  // `fit="fill"` — the crop lives in the transform, not in the source rect, so
  // that the rotation and the crop compose as one matrix rather than two
  // roundings.
  canvas.drawImageRectOptions(
    source.image,
    { x: 0, y: 0, width: source.image.width(), height: source.image.height() },
    { x: 0, y: 0, width, height },
    FILTER_LINEAR,
    MIPMAP_NONE,
    request.paint ?? null,
  )
  canvas.restoreToCount(saved)
}
