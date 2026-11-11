import { animatedFrameAt, animatedFrameResourceId, type AnimatedFrameSchedule } from './animatedImage'
import { activeAt } from './timeline'
import { clipIdForWindow, isPlayableWindow } from './playlist'
import type { Micros } from './time'
import type { VideoOverlay, VideoProject, VideoTransform } from './types'

/**
 * The scene, as commands. **The only interpreter of a project.**
 *
 * Preview and export raster differently — they must, because the V3.3 gate
 * established that Transformer's GL thread cannot call the composition the UI
 * runtime holds. What they may not do is decide *different things about the
 * project*. Scene selection, timing, placement, transforms, opacity and overlay
 * ordering are settled here, once, and both backends receive the answer.
 *
 * ## Symbolic, never native
 *
 * Nothing in a scene is a Skia object, a texture, a paragraph or a canvas. A
 * command names resources — a clip id, a window index, an overlay id — and a
 * backend resolves those names in its own world. This is the whole portability
 * property: a scene produced on the JS runtime can be executed on Media3's GL
 * thread, in a different process image, with no shared handle between them.
 *
 * It is also why a recorded `SkPicture` is *not* this. A picture holds native
 * images, fonts and paragraphs, and in preview's case the external texture that
 * cannot exist in Transformer's EGL context at all.
 *
 * ## Pure and immutable
 *
 * Same project and same instant, same scene — deep-equal, every time. A
 * resolver that read a cache, a clock or a device would make preview and export
 * disagree for reasons neither could see.
 *
 * @experimental
 */

/**
 * The scene schema this build produces and accepts.
 *
 * @experimental
 */
export const VIDEO_SCENE_VERSION = 2

/** A 2×3 affine, row-major: `[a, b, c, d, tx, ty]`. @experimental */
export type SceneMatrix = readonly [number, number, number, number, number, number]

/** The identity affine. @experimental */
export const SCENE_IDENTITY: SceneMatrix = [1, 0, 0, 1, 0, 0]

/**
 * Paint the whole output before anything else.
 *
 * Always first, always present. A backend that skipped it when the picture
 * happens to cover the output would show the previous frame wherever a later
 * scene did not — which is the fade-to-nothing case, and it is not the
 * resolver's business to guess whether coverage holds.
 *
 * @experimental
 */
export interface SceneClear {
  op: 'clear'
  /** `#rrggbb` or `#aarrggbb`. A string so the command stays serializable. */
  color: string
}

/**
 * Draw the decoded video frame for this instant.
 *
 * The source is named, not supplied: `clipId` says which clip the frame must
 * belong to and `windowIndex` says which playlist window a decoder should have
 * produced it from. A backend that holds a frame from another window must
 * refuse rather than draw it — the same rule the preview already enforces, now
 * stated in the scene instead of in one backend's code.
 *
 * @experimental
 */
export interface SceneVideo {
  op: 'video'
  clipId: string
  /** Position among *playable* windows, which is not the clip index. */
  windowIndex: number
  /** Where to read in the source, accounting for trim and speed. */
  sourceTimeUs: Micros
  /** Placement on the output, in normalized units. */
  matrix: SceneMatrix
  /** 0..1, already clamped. */
  opacity: number
}

/**
 * Draw a prepared overlay.
 *
 * `resourceId` names something a backend prepared earlier — a laid-out
 * paragraph, a decoded sticker — and the scene neither holds nor describes it.
 * `kind` is the overlay's open type string, carried so a backend can find the
 * renderer that claims it; the scene never interprets it.
 *
 * @experimental
 */
export interface SceneOverlay {
  op: 'overlay'
  overlayId: string
  kind: string
  resourceId: string
  matrix: SceneMatrix
  opacity: number
  /** Paint order. Ascending, contiguous from 0, decided here and nowhere else. */
  z: number
}

/** @experimental */
export type SceneCommand = SceneClear | SceneVideo | SceneOverlay

/**
 * Everything a backend needs for one instant.
 *
 * @experimental
 */
export interface VideoScene {
  /**
   * Schema version of this command representation.
   *
   * Carried because the scene crosses a boundary: a native interpreter compiled
   * against one shape must **refuse** a scene of another rather than guess at
   * the fields it recognises. Bumped whenever a command's meaning changes, not
   * merely when one is added.
   */
  version: number
  /** The instant this was resolved for. */
  timeUs: Micros
  /** Project coordinates. Layout and placement are expressed in this space. */
  projectSize: { width: number; height: number }
  /**
   * The commands, in paint order.
   *
   * Ordered, not a set: `clear` first, then the video, then overlays by `z`. A
   * backend executes the list and makes no ordering decisions of its own.
   */
  commands: readonly SceneCommand[]
}

/** @experimental */
export interface ResolveSceneOptions {
  /** Painted by the `clear` command. Defaults to opaque black. */
  background?: string
  /**
   * Overlay ids whose resources a backend has prepared.
   *
   * An overlay absent from this set produces no command: the scene describes
   * what can be drawn, and a backend discovering mid-frame that it cannot draw
   * something is how a frame goes out missing an overlay. Omitted, every active
   * overlay is emitted — which is what a caller wants when it prepares
   * eagerly.
   */
  preparedOverlayIds?: readonly string[]
  /**
   * A live gesture's placement for one overlay, in place of the document's.
   *
   * An editor dragging text has to show it under the finger, and the document
   * must not learn about that until the finger lifts — sixty commands a second
   * would put sixty entries in history. So the draft is supplied *here*, to the
   * resolver, rather than applied to the scene afterwards.
   *
   * That distinction is the whole point. Placement, transforms and ordering may
   * exist only in this function; a backend that took a resolved scene and moved
   * a command would be deciding placement, and preview and export would then
   * have two different ideas of where an overlay sits. Passing the override in
   * keeps one implementation with one input more.
   *
   * An exporter never supplies it, so an export is always the committed
   * document.
   */
  overlayTransformDraft?: OverlayTransformDraft
  /**
   * Animated-image schedules, keyed by overlay id.
   *
   * Frame selection is a timing rule and therefore belongs here, not in a
   * renderer or a backend. A schedule enters the resolver as data, exactly as a
   * transform does; an overlay with no entry stays a single static resource.
   */
  animatedSchedules?: Readonly<Record<string, AnimatedFrameSchedule>>
}

/**
 * A live gesture's placement for one overlay.
 *
 * Named rather than written inline wherever it is needed: the resolver, the
 * composition and the host all pass the same shape, and three inline copies is
 * how one of them quietly grows a field the others do not have.
 *
 * @experimental
 */
export interface OverlayTransformDraft {
  id: string
  transform: VideoTransform
}

/**
 * The affine that places an item of `size` under `transform`.
 *
 * Normalized throughout: the centre is `transform.x`/`y` in 0..1 of the output,
 * and the item's own extent is in the same units. A backend multiplies by its
 * own output size and by nothing else, which is what keeps a 390 px preview and
 * a 4096 px export placing identically.
 *
 * Order is `translate(centre) · rotate · scale·flip · translate(-half)`, the
 * same order the preview composition fixed — flip and scale apply to the item,
 * then rotation, then placement.
 *
 * @experimental
 */
/**
 * **The canonical convention.** The matrix maps the untransformed frame box
 * into **project space**, and already includes the box's anchor/centre.
 *
 * An interpreter applies it and nothing else. It must not centre the result
 * again: `tx`/`ty` place the centre already, and a second centring adds
 * `(I − L)·centre` — zero for identity and pure translation, which is exactly
 * the set of cases that still look correct, and non-zero for every scale,
 * rotation and flip. That defect displaced a 0.55 scale by a full half-extent
 * and pushed a flip entirely off the canvas.
 *
 * Project aspect is accounted for **here and only here**, when the normalised
 * `x`/`y` become project coordinates. `R·S` is therefore built in project units
 * and stays isotropic, so a rotation on a non-square project is a rotation and
 * not a shear.
 *
 * `boxHalfWidth`/`boxHalfHeight` are the half-extent of the thing being placed:
 * half the project for a video, which fills it, and zero for an overlay, whose
 * extent only its renderer knows.
 *
 * @experimental
 */
export function sceneMatrixFor(
  transform: VideoTransform,
  projectWidth: number,
  projectHeight: number,
  boxHalfWidth: number,
  boxHalfHeight: number,
): SceneMatrix {
  'worklet'
  const scale = Number.isFinite(transform.scale) ? transform.scale : 1
  const sx = transform.flipX === true ? -scale : scale
  const sy = transform.flipY === true ? -scale : scale
  const rotation = Number.isFinite(transform.rotation) ? transform.rotation : 0
  const cos = Math.cos(rotation)
  const sin = Math.sin(rotation)
  // R · S
  const a = cos * sx
  const b = sin * sx
  const c = -sin * sy
  const d = cos * sy
  /*
    The one place a normalised document value becomes a project coordinate.

    `transform.x`/`y` are stored normalised and stay that way; this converts
    them, once, and nothing downstream converts again. Doing it here is also
    what makes the linear part isotropic: `R·S` is built in project units, so a
    rotation is a rotation rather than a shear on a non-square project.
  */
  const cx = transform.x * projectWidth
  const cy = transform.y * projectHeight
  // The box's own centre, folded in, so the matrix already carries its anchor.
  const tx = cx - (a * boxHalfWidth + c * boxHalfHeight)
  const ty = cy - (b * boxHalfWidth + d * boxHalfHeight)
  /*
    Zero, never negative zero — and written out rather than called.

    `-0` is real here (`sin(0)` makes one) and does not survive JSON, so a scene
    would carry `-0` on one side of the boundary and `0` on the other. The
    normalisation is inlined because a module-private helper called from a
    worklet resolves to `undefined` on the UI runtime and nowhere else — the
    fifth time that has bitten this codebase, and it presents as
    `undefined is not a function` raised in the caller.
  */
  return [
    a === 0 ? 0 : a,
    b === 0 ? 0 : b,
    c === 0 ? 0 : c,
    d === 0 ? 0 : d,
    tx === 0 ? 0 : tx,
    ty === 0 ? 0 : ty,
  ]
}

/**
 * Resolve the scene at `timeUs`.
 *
 * Pure: no clock, no cache, no device. Deep-equal for equal inputs.
 *
 * @experimental
 */
export function resolveVideoScene(
  project: VideoProject,
  timeUs: Micros,
  options: ResolveSceneOptions = {},
): VideoScene {
  'worklet'
  const commands: SceneCommand[] = [
    { op: 'clear', color: options.background ?? '#ff000000' },
  ]

  // One lookup. The clip, its transform, its opacity and the overlays on screen
  // all come from here, so they cannot describe different instants.
  // `timeUs` is rounded once here, then the same value decides the active clip
  // and every animated frame below. A resolver never invents a second clock.
  const resolvedTimeUs = Math.max(0, Math.round(timeUs))
  const scene = activeAt(project, resolvedTimeUs)

  const active = scene.clip
  if (active !== null) {
    const clip = active.placement.clip
    // The window index is a position among *playable* clips: a photo or an
    // empty trim produces no window, so clips[i] and window i are different
    // clips. Resolved through the same rule `playlistOf` uses.
    let windowIndex = -1
    if (isPlayableWindow(clip)) {
      let seen = 0
      for (let i = 0; i < project.clips.length; i += 1) {
        const candidate = project.clips[i]!
        if (!isPlayableWindow(candidate)) continue
        if (candidate.id === clip.id) {
          windowIndex = seen
          break
        }
        seen += 1
      }
    }
    if (windowIndex >= 0) {
      commands.push({
        op: 'video',
        clipId: clip.id,
        windowIndex,
        sourceTimeUs: active.sourceTime,
        // The video fills the project, so its half-extent is half the project.
        matrix: sceneMatrixFor(
          clip.transform,
          project.size.width,
          project.size.height,
          project.size.width / 2,
          project.size.height / 2,
        ),
        opacity: Number.isFinite(clip.opacity)
          ? Math.max(0, Math.min(1, clip.opacity))
          : 1,
      })
    }
  }

  const prepared = options.preparedOverlayIds
  const draft = options.overlayTransformDraft
  const schedules = options.animatedSchedules
  let z = 0
  for (let i = 0; i < scene.overlays.length; i += 1) {
    const overlay: VideoOverlay = scene.overlays[i]!
    if (prepared !== undefined && prepared.indexOf(overlay.id) < 0) continue
    const schedule = schedules?.[overlay.id]
    // The local clock starts at the overlay's own timeline start. Frame choice
    // stays in this resolver so preview and export cannot select differently.
    const frameIndex = schedule
      ? animatedFrameAt(schedule, Math.max(0, resolvedTimeUs - overlay.start))
      : 0
    commands.push({
      op: 'overlay',
      overlayId: overlay.id,
      kind: overlay.type,
      // Symbolic: the backend looks this up in whatever it prepared. The scene
      // never holds a paragraph, an image or a texture.
      resourceId: schedule
        ? animatedFrameResourceId(overlay.id, frameIndex)
        : overlay.id,
      // Overlay extent is not known to the resolver — a text block sizes to its
      // content — so placement carries the centre and the backend applies its
      // measured half-extent. The rotation and scale are settled here.
      // The live gesture's placement when this is the overlay being dragged,
      // and the document's otherwise. Still resolved here, by the same formula.
      matrix: sceneMatrixFor(
        draft !== undefined && draft.id === overlay.id ? draft.transform : overlay.transform,
        project.size.width,
        project.size.height,
        0,
        0,
      ),
      opacity: Number.isFinite(overlay.opacity)
        ? Math.max(0, Math.min(1, overlay.opacity))
        : 1,
      z,
    })
    z += 1
  }

  return {
    version: VIDEO_SCENE_VERSION,
    timeUs: resolvedTimeUs,
    projectSize: { width: project.size.width, height: project.size.height },
    commands,
  }
}

/**
 * Which clip a window index belongs to, for a backend verifying a frame.
 *
 * Re-exported here so a backend interpreting a scene has one import rather than
 * reaching into the playlist module for a rule the scene already depends on.
 *
 * @experimental
 */
export const sceneClipIdForWindow = clipIdForWindow
