import { activeAt, clipIdForWindow, type VideoProject, type VideoTransform } from '@pictor/video-core'
import type { SkCanvas, SkColor, SkImage, SkPaint } from '@shopify/react-native-skia'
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
  /**
   * Which **playlist window** this decoded frame came from.
   *
   * A plain integer, so the identity is platform-neutral: an Android player
   * reports a media-item index, and any other decoder can report the same
   * ordinal without either side learning the other's types. Resolved to a clip
   * by `clipIdForWindow`, which is the same rule `playlistOf` uses to decide
   * which clips become windows.
   *
   * **Negative means unknown.** A decoder that cannot say goes unverified
   * rather than being refused, so an adapter without the signal keeps working —
   * but it is unverified, not verified, and the outcome says so.
   */
  windowIndex: number
}

/**
 * Everything needed to compose one frame.
 *
 * @experimental
 */
export interface VideoFrameRequest {
  /**
   * The project. The composition resolves the scene from it rather than being
   * told what the scene is.
   */
  project: VideoProject
  /**
   * The timeline instant being composed, in integer microseconds.
   *
   * **Authoritative.** `activeAt(project, timeUs)` decides which clip is on
   * screen and therefore whose transform is applied; the caller does not get to
   * pre-select. A caller that resolved the clip itself and passed the answer in
   * would make export and preview agree only as long as their two resolutions
   * did, which is the class of divergence this whole path exists to prevent.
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
   * preview did — and, because clip opacity multiplies *into* this rather than
   * replacing it, omitting it at opacity 1 keeps the draw byte-for-byte what it
   * was before opacity existed.
   *
   * **Never mutated.** A caller may reuse one paint across every frame and
   * across other drawing; the composition copies it when it needs a different
   * alpha.
   */
  paint?: SkPaint | null
  /**
   * Make a paint, for when clip opacity needs one and the caller gave none.
   *
   * Injected rather than imported so this module keeps to type-only imports
   * from Skia and stays testable in plain Node. Called at most once per
   * composition, and only on the partial-opacity path.
   */
  makePaint?: () => SkPaint
  /**
   * What the stage is, behind the picture.
   *
   * Painted before the source whenever the source might not cover it — a clip
   * at less than full opacity, or one placed by a transform that leaves canvas
   * showing. Without it, a clip fading out would reveal whatever the canvas
   * last held, which is the previous frame: a fade that dissolves into a stale
   * still rather than into the stage.
   */
  background?: SkColor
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
 * Whether a transform is the identity, and therefore need not be applied.
 *
 * An algebraic shortcut, not a mode. `T(c)·R(0)·S(1)·T(-c)` is the identity
 * matrix, but it is the identity reached through four float concatenations, and
 * the established pixel floor for this path is a max channel delta of 1 — so a
 * frame with no user transform skips the arithmetic entirely and is bit-exact
 * rather than merely close.
 *
 * @experimental
 */
export function isIdentityTransform(t: VideoTransform): boolean {
  'worklet'
  return (
    t.x === 0.5 &&
    t.y === 0.5 &&
    t.scale === 1 &&
    t.rotation === 0 &&
    t.flipX !== true &&
    t.flipY !== true
  )
}

/**
 * What a composition did, so a caller can tell the three apart.
 *
 * `mismatch` exists because the alternative is silence: a decoded frame from
 * the previous window drawn with the *current* clip's transform is a wrong
 * picture that looks like a right one, and at a seam it is the likeliest wrong
 * picture there is.
 *
 * @experimental
 */
export type ComposeOutcome =
  /** A frame was drawn, and its window matched the clip `activeAt` selected. */
  | 'drawn'
  /** Drawn, but the decoder did not say which window the frame came from. */
  | 'unverified'
  /** Nothing to draw: no clip at this instant, or nothing decoded yet. */
  | 'empty'
  /**
   * Partial opacity was asked for and no paint was available to express it.
   *
   * A caller supplying neither `paint` nor `makePaint` cannot render a clip at
   * anything but full opacity, so the composition refuses rather than drawing it
   * opaque and losing the edit without saying so.
   */
  | 'unpaintable'
  /**
   * The decoded frame belongs to another clip. Nothing was drawn.
   *
   * **The caller decides what that means, and the two callers differ.** Preview
   * keeps the last picture it verified: a held frame for a tick or two is
   * invisible, and going black at every seam would not be. An exporter must
   * *not* do that — writing the previous clip's picture at this timestamp
   * encodes a wrong frame permanently — so it waits for a frame whose window
   * matches, or fails.
   *
   * That policy lives in the callers precisely so it is not a branch in here. A
   * `mode` parameter would make the composition produce different pixels for
   * preview and export, which is the one thing this function exists to prevent;
   * an outcome lets them behave differently while composing identically.
   */
  | 'mismatch'

/**
 * Draw one frame of the project onto `canvas`.
 *
 * ## Transform order, defined once
 *
 * Two transforms meet here and they are not interchangeable:
 *
 * ```
 * canvas  ←  user VideoTransform  ←  source orientation (OES)  ←  image
 *            (outer)                 (inner)
 * ```
 *
 * The **source orientation is innermost**. It is a property of how the decoder
 * stored the pixels — a portrait recording delivered as a rotated landscape
 * buffer — so it must be undone before anything else looks at the picture. The
 * **user transform is outermost**: it places an already-upright clip on the
 * canvas. Swapping them rotates the placement by the source's storage
 * orientation, which is invisible on an unrotated source and wrong on every
 * rotated one — the reason this is stated here rather than left to the order
 * two calls happen to appear in.
 *
 * Within the user transform the order is `translate(centre) · rotate · scale ·
 * translate(-half)`, so a point in image space is flipped and scaled first, then
 * rotated, then placed. Flip-then-rotate and rotate-then-flip differ for every
 * angle that is not a multiple of 180°, so that too is a decision rather than an
 * accident.
 *
 * Rotation is **radians, positive clockwise**, matching a y-down canvas.
 *
 * Leaves the canvas matrix as it found it: the caller may be compositing this
 * into a larger scene, and a composition that leaks a transform is one that
 * works alone and fails in company.
 *
 * @experimental
 */
export function composeVideoFrame(canvas: SkCanvas, request: VideoFrameRequest): ComposeOutcome {
  'worklet'
  const { project, timeUs, width, height, source } = request
  if (!(width > 0) || !(height > 0)) return 'empty'
  // Nothing decoded yet, or a transform that decoded to nothing usable. Drawing
  // the identity here would stretch whatever the last frame was across the
  // output; drawing nothing leaves the canvas as the caller prepared it.
  if (!source.image) return 'empty'
  if (source.transform.length === 0) return 'empty'

  // The authoritative question, asked here rather than answered by the caller.
  const active = activeAt(project, timeUs).clip
  if (active === null) return 'empty'
  const clip = active.placement.clip

  /*
    The seam check.

    A window index is a position among the *playable* clips, so it is resolved
    through `clipIdForWindow` — the same rule `playlistOf` uses — rather than by
    indexing `project.clips`. A frame that arrived from window 0 while the
    playhead has already crossed into clip 1 is a stale previous-window frame,
    and drawing it would apply clip 1's transform to clip 0's pixels.
  */
  let outcome: ComposeOutcome = 'drawn'
  if (source.windowIndex < 0) {
    outcome = 'unverified'
  } else {
    const arrived = clipIdForWindow(project, source.windowIndex)
    if (arrived !== clip.id) return 'mismatch'
  }

  /*
    Clip opacity, resolved from the same `activeAt` result as the transform and
    the identity check — one lookup, one clip, no chance of the three describing
    different clips.

    It multiplies into the caller's alpha rather than replacing it: a caller
    fading the whole composition and a clip at half opacity should compound, not
    fight. At an effective alpha of 1 the paint is passed through untouched —
    `null` when the caller gave none — so the common case is the same draw call
    it was before opacity existed.
  */
  const opacity = Number.isFinite(clip.opacity) ? Math.max(0, Math.min(1, clip.opacity)) : 1
  const callerAlpha = request.paint ? request.paint.getAlphaf() : 1
  const alpha = callerAlpha * opacity

  const saved = canvas.save()
  const t = clip.transform
  /*
    The stage, painted only when the source might not cover it.

    An algebraic guard, like the identity transform above: a fully opaque clip
    under the identity transform fills the output exactly, so the background is
    invisible and painting it would only cost a full-surface fill on the hot
    path. Anything else — a fade, a scale, a rotation, a move — can leave canvas
    showing, and what shows must be the stage rather than the last frame.
  */
  if (request.background !== undefined && (alpha < 1 || !isIdentityTransform(t))) {
    canvas.drawColor(request.background)
  }
  // Outer: where the clip sits on the canvas. Skipped when it is the identity,
  // so an untransformed frame is bit-exact rather than four concatenations away.
  if (!isIdentityTransform(t)) {
    canvas.translate(t.x * width, t.y * height)
    canvas.rotate(t.rotation * DEGREES, 0, 0)
    const sx = t.flipX === true ? -t.scale : t.scale
    const sy = t.flipY === true ? -t.scale : t.scale
    canvas.scale(sx, sy)
    canvas.translate(-width / 2, -height / 2)
  }
  if (alpha <= 0) {
    // Fully transparent: no source pixels at all, and the stage above is what
    // remains. Drawing with a zero alpha would be the same picture by a longer
    // route, but only if every blend mode in play is source-over — skipping is
    // the statement that nothing of this clip is meant to appear.
    canvas.restoreToCount(saved)
    return outcome
  }

  /*
    The paint for the draw.

    Copied, never mutated: a caller may reuse one paint for every frame and for
    other drawing besides, and setting alpha on it would leak this clip's
    opacity into everything else it touches.
  */
  let paint: SkPaint | null = request.paint ?? null
  if (alpha < 1) {
    const derived = request.paint ? request.paint.copy() : request.makePaint?.()
    if (!derived) {
      // Partial opacity was asked for and there is no paint to express it with.
      // Refusing is the honest outcome: drawing opaque would silently ignore
      // the edit, which is the failure this whole path is built to avoid.
      canvas.restoreToCount(saved)
      return 'unpaintable'
    }
    derived.setAlphaf(alpha)
    paint = derived
  }

  // Inner: undo how the decoder stored the pixels.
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
    paint,
  )
  canvas.restoreToCount(saved)
  return outcome
}
