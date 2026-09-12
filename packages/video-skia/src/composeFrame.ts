import type { SceneOverlay, SceneVideo, VideoScene } from '@pictor-sdk/video-core'
import type { SkCanvas, SkColor, SkImage, SkPaint } from '@shopify/react-native-skia'
import {
  cachedMeasurement,
  pruneOverlayMeasurements,
  rememberMeasurement,
  rendererForType,
  type OverlayMeasurementCache,
  type OverlayRegistry,
  type OverlayRenderContext,
} from './overlays'
import type { TextureTransformList } from './textureMatrix'

/**
 * One frame of a Pictor video scene, drawn onto a canvas.
 *
 * **An interpreter, not a resolver.** It receives a `VideoScene` that something
 * else produced and executes the commands in it. It does not call `activeAt`,
 * `clipAt`, `layout`, `timelineToSource` or `playlistOf`, and it never sees a
 * `VideoProject` — because the V3.3 gate established that export cannot call
 * this code at all, so anything it decided about a project would have to be
 * decided a second time in another language.
 *
 * `resolveVideoScene` owns command ordering, active-item selection, transforms,
 * opacity, window identity and overlay placement. What is left here is the one
 * thing a backend genuinely knows and the resolver cannot: how to map project
 * space onto the surface it is drawing into, and how to raster.
 *
 * ## Two tables, two rules
 *
 * The **scene** is symbolic and JSON-portable: ids, indices, numbers. The
 * **resources** table is the opposite — it holds the decoded frame and whatever
 * a host prepared for each overlay, and those are native objects that exist
 * only in the runtime that made them. Keeping them apart is what lets the same
 * scene drive a backend that shares no handle with this one.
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
 * Apply a Skia transform list to a canvas, in array order.
 *
 * The source's own crop and orientation, from the `SurfaceTexture` matrix. A
 * property of the decoded buffer rather than of the scene, so the resolver
 * neither knows nor states it — this is the one piece of drawing the backend
 * genuinely owns.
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
 * The decoded video frame, and which window it came from.
 *
 * Both identities are carried because both are checked: a scene names a clip
 * *and* the playlist window a decoder should have produced its frame from, and
 * a frame satisfying one but not the other is stale.
 *
 * @experimental
 */
export interface VideoFrameSource {
  /** The decoded picture. `null` before anything has been decoded. */
  image: SkImage | null
  /** Crop and orientation for this source, as a Skia transform list. */
  transform: TextureTransformList
  /** Which clip this frame belongs to. Empty when the decoder cannot say. */
  clipId: string
  /** Which playlist window produced it. Negative when unknown. */
  windowIndex: number
}

/**
 * The native side of a scene: everything the symbolic names refer to.
 *
 * Deliberately separate from {@link VideoScene}, which must stay JSON-portable.
 * This table may hold anything — a decoded frame, a laid-out paragraph, a
 * texture — because it never crosses a runtime boundary.
 *
 * @experimental
 */
export interface VideoSceneResources {
  /** The frame for this instant, or null when nothing has been decoded. */
  video: VideoFrameSource | null
  /**
   * Prepared overlay resources, by overlay id.
   *
   * Opaque: this package neither inspects an entry nor reconstructs a
   * `VideoOverlay` from one. It hands the entry to the renderer claiming the
   * command's `kind`, and that renderer is the only thing that knows what it is.
   */
  overlays: Readonly<Record<string, unknown>>
}

/** @experimental */
export interface VideoFrameRequest {
  /**
   * The scene to draw, from `resolveVideoScene`.
   *
   * The only interpreter of a project is the resolver. This executes what it
   * produced and decides nothing about the timeline.
   */
  scene: VideoScene
  /** What the scene's names refer to, in this runtime. */
  resources: VideoSceneResources
  /** Output width in pixels. Preview passes the fitted rect; export the export size. */
  width: number
  /** Output height in pixels. */
  height: number
  /**
   * Paint for the source draw. Optional, and never mutated.
   *
   * Clip opacity multiplies into its alpha rather than replacing it, so
   * omitting it at full opacity keeps the draw byte-for-byte what it was.
   */
  paint?: SkPaint | null
  /** Make a paint, for when opacity needs one and the caller gave none. */
  makePaint?: () => SkPaint
  /** Renderers for the overlay kinds this scene uses. */
  overlays?: OverlayRegistry
  /** Measurements already taken. Strongly advised; text is expensive to lay out. */
  overlayCache?: OverlayMeasurementCache
}

/**
 * What a composition did, so a caller can tell the outcomes apart.
 *
 * They are distinct because they need different responses: a pending overlay
 * will arrive and a caller should wait, an unknown one never will, a missing
 * frame is a decoder that has not caught up, and a mismatched frame is stale.
 *
 * @experimental
 */
export type ComposeOutcome =
  /** Everything the scene asked for was drawn. */
  | 'drawn'
  /** Drawn, but the decoder did not say which window its frame came from. */
  | 'unverified'
  /** The scene asked for nothing drawable. */
  | 'empty'
  /** A `video` command with no decoded frame to satisfy it. */
  | 'missing-video'
  /**
   * The decoded frame belongs to another clip or another window.
   *
   * **The caller decides what that means, and the two callers differ.** Preview
   * keeps the last picture it verified: a held frame for a tick is invisible and
   * going black at every seam would not be. An exporter must not — writing the
   * previous clip's picture at this timestamp encodes a wrong frame permanently
   * — so it waits for a matching frame, or fails.
   */
  | 'mismatch'
  /** A command this interpreter does not know. A newer scene than this build. */
  | 'unknown-command'
  /** No renderer claims an overlay command's kind. */
  | 'overlay-unknown'
  /** Two renderers claim one kind. Registration should have refused. */
  | 'overlay-duplicate'
  /** No resource in the table for an overlay the scene named. */
  | 'overlay-missing'
  /** An overlay cannot be measured yet. Preview holds; export waits or fails. */
  | 'overlay-pending'
  /** An overlay measured to something undrawable. */
  | 'overlay-invalid'
  /** A renderer threw while drawing. The rest of the frame still composed. */
  | 'overlay-failed'
  /** Partial opacity was asked for and no paint was available to express it. */
  | 'unpaintable'

/** Severity, so one frame reports the most actionable thing that went wrong. */
export function composeOutcomeRank(o: ComposeOutcome): number {
  'worklet'
  if (o === 'mismatch') return 9
  if (o === 'missing-video') return 8
  if (o === 'overlay-pending') return 7
  if (o === 'overlay-duplicate') return 6
  if (o === 'unknown-command') return 6
  if (o === 'overlay-invalid') return 5
  if (o === 'unpaintable') return 5
  if (o === 'overlay-missing') return 4
  if (o === 'overlay-failed') return 3
  if (o === 'overlay-unknown') return 2
  // Above `drawn`: a frame drawn from a source that could not identify itself
  // is not the same report as one that could, and a caller waiting on identity
  // needs to see the difference.
  if (o === 'unverified') return 1
  return 0
}

/**
 * `#aarrggbb` or `#rrggbb` to the float colour `drawColor` takes.
 *
 * Exported because the interpreter calls it from a worklet, where a
 * module-private function is not linked.
 *
 * @experimental
 */
export function colorFromHex(hex: string): SkColor {
  'worklet'
  const raw = hex.charAt(0) === '#' ? hex.slice(1) : hex
  const value = parseInt(raw, 16)
  const hasAlpha = raw.length === 8
  const a = hasAlpha ? ((value >>> 24) & 0xff) / 255 : 1
  const r = ((value >>> 16) & 0xff) / 255
  const g = ((value >>> 8) & 0xff) / 255
  const b = (value & 0xff) / 255
  return new Float32Array([r, g, b, a]) as unknown as SkColor
}

/**
 * Apply a scene matrix, whose translation is normalized and whose linear part
 * is not.
 *
 * That split is what makes a 390 px preview and a 4096 px export place
 * identically: the resolver expresses position in 0..1 of the output and shape
 * in units the output does not affect.
 *
 * @experimental
 */
export function applySceneMatrix(
  canvas: SkCanvas,
  m: readonly [number, number, number, number, number, number],
  width: number,
  height: number,
  projectWidth: number,
  projectHeight: number,
): void {
  'worklet'
  /*
    Applied, not re-centred.

    The matrix maps the untransformed box into project space and already carries
    its anchor. Centring it again adds `(I − L)·centre`, which is zero for
    identity and pure translation — the cases that kept looking right — and
    non-zero for every scale, rotation and flip.

    Project to output is the only conversion left. It is a similarity when the
    two share an aspect, and the conjugation below is correct even when they do
    not, rather than silently shearing.
  */
  const sx = width / projectWidth
  const sy = height / projectHeight
  canvas.translate(m[4] * sx, m[5] * sy)
  canvas.concat([m[0], m[2] * (sx / sy), 0, m[1] * (sy / sx), m[3], 0, 0, 0, 1])
}

/** The overlay ids a scene names, for pruning. @experimental */
export function sceneOverlayIds(scene: VideoScene): string[] {
  'worklet'
  const ids: string[] = []
  for (let i = 0; i < scene.commands.length; i += 1) {
    const command = scene.commands[i]!
    if (command.op === 'overlay') ids.push(command.overlayId)
  }
  return ids
}

/** Execute one `video` command. Exported for worklet linkage. @experimental */
export function drawSceneVideo(
  canvas: SkCanvas,
  command: SceneVideo,
  request: VideoFrameRequest,
): ComposeOutcome {
  'worklet'
  const source = request.resources.video
  if (source === null || source.image === null) return 'missing-video'
  if (source.transform.length === 0) return 'missing-video'

  /*
    Both identities, because the scene names both.

    A frame matching the window but not the clip, or the clip but not the
    window, is not the frame this instant asked for — and drawing it puts one
    clip's placement on another clip's pixels, at a seam, which is the wrong
    picture that looks most like a right one.
  */
  let outcome: ComposeOutcome = 'drawn'
  const windowKnown = source.windowIndex >= 0
  const clipKnown = source.clipId.length > 0
  if (!windowKnown && !clipKnown) {
    outcome = 'unverified'
  } else {
    if (windowKnown && source.windowIndex !== command.windowIndex) return 'mismatch'
    if (clipKnown && source.clipId !== command.clipId) return 'mismatch'
  }

  const alpha = (request.paint ? request.paint.getAlphaf() : 1) * command.opacity
  if (alpha <= 0) return outcome

  let paint: SkPaint | null = request.paint ?? null
  if (alpha < 1) {
    const derived = request.paint ? request.paint.copy() : request.makePaint?.()
    if (!derived) return 'unpaintable'
    derived.setAlphaf(alpha)
    paint = derived
  }

  const { width, height } = request
  const saved = canvas.save()
  const m = command.matrix
  /*
    The identity check, written out.

    An algebraic shortcut — the concatenation is the identity either way, but
    reaching it through float ops costs the bit-exactness the pixel gate is held
    to. Inlined rather than called: a helper declared after its caller resolves
    to `undefined` in a worklet, which is the sixth time this has bitten and it
    always presents as `undefined is not a function` raised in the caller.
  */
  if (!(m[0] === 1 && m[1] === 0 && m[2] === 0 && m[3] === 1 && m[4] === 0 && m[5] === 0)) {
    // Applied once, with no second centring: the matrix already carries the
    // box's anchor. See `applySceneMatrix` for why that mattered.
    const projectSize = request.scene.projectSize
    const sx = width / projectSize.width
    const sy = height / projectSize.height
    canvas.translate(m[4] * sx, m[5] * sy)
    canvas.concat([m[0], m[2] * (sx / sy), 0, m[1] * (sy / sx), m[3], 0, 0, 0, 1])
  }
  // Innermost: undo how the decoder stored the pixels. A property of the
  // buffer, not of the scene, so the resolver neither knows nor states it.
  applyTransformList(canvas, source.transform)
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

/**
 * Whether a scene matrix is the identity and can be skipped.
 *
 * An algebraic shortcut, not a mode: the concatenation is the identity either
 * way, but reaching it through float ops costs the bit-exactness the pixel gate
 * is held to.
 *
 * @experimental
 */
export function isIdentitySceneMatrix(
  m: readonly [number, number, number, number, number, number],
): boolean {
  'worklet'
  return m[0] === 1 && m[1] === 0 && m[2] === 0 && m[3] === 1 && m[4] === 0 && m[5] === 0
}

/** Execute one `overlay` command. Exported for worklet linkage. @experimental */
export function drawSceneOverlay(
  canvas: SkCanvas,
  command: SceneOverlay,
  request: VideoFrameRequest,
  context: OverlayRenderContext,
): ComposeOutcome {
  'worklet'
  const registry = request.overlays
  if (!registry) return 'overlay-unknown'
  if (registry.duplicates.length > 0) return 'overlay-duplicate'

  const renderer = rendererForType(registry, command.kind)
  if (renderer === null) return 'overlay-unknown'

  // Strictly by id, and opaque: what comes back is handed to the renderer
  // untouched.
  const resource = request.resources.overlays[command.resourceId]
  if (resource === undefined) return 'overlay-missing'

  const projectSize = context.projectSize
  const cache = request.overlayCache
  let measurement = cache
    ? cachedMeasurement(cache, command.overlayId, resource, renderer, projectSize)
    : null
  if (measurement === null) {
    measurement = renderer.measure(command.overlayId, resource, context)
    if (cache) {
      rememberMeasurement(cache, command.overlayId, resource, renderer, projectSize, measurement)
    }
  }
  if (measurement.status === 'pending') return 'overlay-pending'
  if (measurement.status === 'invalid') return 'overlay-invalid'
  const size = measurement.size
  if (
    !Number.isFinite(size.width) ||
    !Number.isFinite(size.height) ||
    !(size.width > 0) ||
    !(size.height > 0)
  ) {
    return 'overlay-invalid'
  }

  const alpha = command.opacity
  if (alpha <= 0) return 'drawn'

  const { width, height } = request
  const saved = canvas.save()
  // Project space, then the scene's placement, then the overlay's own measured
  // half-extent — the one number the resolver cannot know, and the only thing
  // about placement decided here.
  canvas.scale(width / projectSize.width, height / projectSize.height)
  // Project units already: the resolver converted the normalised placement
  // once, so multiplying by the project size here would convert it twice.
  canvas.translate(command.matrix[4], command.matrix[5])
  canvas.concat([
    command.matrix[0], command.matrix[2], 0,
    command.matrix[1], command.matrix[3], 0,
    0, 0, 1,
  ])
  canvas.translate(-size.width / 2, -size.height / 2)

  let layered = -1
  let outcome: ComposeOutcome = 'drawn'
  if (alpha < 1) {
    const paint = request.makePaint ? request.makePaint() : null
    if (!paint) {
      canvas.restoreToCount(saved)
      return 'unpaintable'
    }
    paint.setAlphaf(alpha)
    layered = canvas.saveLayer(paint, { x: 0, y: 0, width: size.width, height: size.height })
  }
  try {
    renderer.draw(canvas, command.overlayId, resource, size, context)
  } catch {
    // A renderer is host code. It must not be able to take the frame down.
    outcome = 'overlay-failed'
  }
  if (layered >= 0) canvas.restoreToCount(layered)
  canvas.restoreToCount(saved)
  return outcome
}

/**
 * Execute a scene.
 *
 * Walks the commands in the order the resolver put them in and makes no
 * ordering decision of its own.
 *
 * @experimental
 */
export function composeVideoFrame(canvas: SkCanvas, request: VideoFrameRequest): ComposeOutcome {
  'worklet'
  const { scene, width, height } = request
  if (!(width > 0) || !(height > 0)) return 'empty'
  const projectSize = scene.projectSize
  if (
    !Number.isFinite(projectSize.width) ||
    !Number.isFinite(projectSize.height) ||
    !(projectSize.width > 0) ||
    !(projectSize.height > 0)
  ) {
    return 'empty'
  }

  const context: OverlayRenderContext = { projectSize, timeUs: scene.timeUs }
  const cache = request.overlayCache
  // Pruned once per scene identity, not once per frame.
  if (cache) pruneOverlayMeasurements(cache, scene, sceneOverlayIds(scene))

  let outcome: ComposeOutcome = 'empty'
  let rank = 0
  for (let i = 0; i < scene.commands.length; i += 1) {
    const command = scene.commands[i]!
    let step: ComposeOutcome
    if (command.op === 'clear') {
      // Unconditional. Deciding here that a covering picture makes it redundant
      // would be a placement decision taken in a backend, and two backends would
      // then have to agree about coverage.
      canvas.drawColor(colorFromHex(command.color))
      step = 'drawn'
    } else if (command.op === 'video') {
      step = drawSceneVideo(canvas, command, request)
    } else if (command.op === 'overlay') {
      step = drawSceneOverlay(canvas, command, request, context)
    } else {
      step = 'unknown-command'
    }
    const stepRank = composeOutcomeRank(step)
    if (stepRank > rank) {
      rank = stepRank
      outcome = step
    } else if (outcome === 'empty' && step === 'drawn') {
      outcome = 'drawn'
    } else if (outcome === 'empty' && step === 'unverified') {
      outcome = 'unverified'
    }
  }
  return outcome
}
