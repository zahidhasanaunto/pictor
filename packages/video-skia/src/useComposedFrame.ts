import {
  Skia,
  type SkImage,
  type SkPicture,
  type SkPictureRecorder,
} from '@shopify/react-native-skia'
import { useMemo } from 'react'
import { useFrameCallback, useSharedValue, type SharedValue } from 'react-native-reanimated'
import {
  resolveVideoScene,
  type AnimatedFrameSchedule,
  type OverlayTransformDraft,
  type VideoProject,
} from '@pictor-sdk/video-core'
import { animatedFrameSignature } from './animatedPreview'
import { createOverlayMeasurementCache, revisionOf, type OverlayRegistry } from './overlays'
import { composeVideoFrame } from './composeFrame'
import type { TextureTransformList } from './textureMatrix'

/**
 * Preview's end of the single composition path.
 *
 * Records {@link composeVideoFrame} into an `SkPicture` for a `<Picture>` to
 * draw. An exporter will call the same function against a different canvas;
 * **this hook adds no drawing of its own**, and if it ever does, preview and
 * export have diverged and the invariant is gone.
 *
 * ## Why a hook, and why here
 *
 * The recording runs in a worklet, and a worklet-marked function imported across
 * a package boundary is not linked at the call site — it fails at runtime with
 * "undefined is not a function". So everything that must run on the UI runtime
 * stays inside this package and is reached through a hook, exactly as
 * `useExternalTexture` does and for the same reason.
 *
 * That is also why the recorder is opened by hand rather than through RNSkia's
 * `createPicture`, which is itself a worklet-marked export of another package.
 * `Skia` is a host object, not a worklet, so capturing it is safe.
 *
 * ## What is recorded, and how often
 *
 * The first version recorded once per *display* frame. On a 90 Hz panel showing
 * 30 fps video that is three recordings per video frame, and it kept recording
 * at 90 Hz while paused — and each recording allocates a `JsiSkCanvas` and a
 * `JsiSkPicture`, both created with `JSI_CREATE_HOST_OBJECT_WITH_MEMORY_PRESSURE`,
 * so the churn is reported to the garbage collector rather than being invisible.
 *
 * It now records **once per latched frame** and replays the picture for the
 * display ticks in between:
 *
 * - The **recorder is created once** and reused. `SkPictureRecorder` is
 *   designed for repeated `beginRecording`/`finishRecordingAsPicture` cycles, so
 *   there is no reason to build one per frame.
 * - The **picture is not reused across a latch**, and that is not an oversight.
 *   `MakeImageFromNativeTextureUnstable` returns the same JS wrapper but installs
 *   a *new* inner `sk_sp<SkImage>` on every call, and a picture captures the
 *   inner image, not the wrapper. A picture held across a latch would therefore
 *   draw the previous `SkImage`; held across a surface generation it would
 *   reference a texture that has been destroyed. Within one latch the inner
 *   image is unchanged, so replaying is exactly correct — which is the whole
 *   window the reuse takes.
 *
 * ## The ticks in between do nothing at all
 *
 * A tick that finds the same latched frame **returns without touching the
 * shared value**, so no redraw is scheduled. That is not a shortcut: the picture
 * is unchanged and so is the texture it samples, so a redraw would repaint
 * identical pixels. The canvas is opaque and keeps what it last drew.
 *
 * The version before this one re-notified on those ticks, to keep the redraw
 * rate at the panel rate as the declarative preview had it. Reanimated's
 * `valueSetter` short-circuits on `mutable._value === value`, so reassigning the
 * same picture notifies nobody — `modify(undefined, true)` was used to force it.
 * **It was measured and it was much worse:** scrub p99 went from 11–13 ms to
 * 21–26 ms and missed vsync from 0 to 4–10, reproducibly, across interleaved
 * runs. `modify` reaches `mutable._value`, whose UI-runtime setter calls
 * `setDirty` → `dirtyFlag.setBlocking(...)`, a blocking cross-runtime write, and
 * paying that once per display frame costs far more than the allocation it was
 * saving.
 *
 * So the redraw rate now follows the video's frame rate rather than the panel's,
 * which is the rate at which the picture actually changes.
 *
 * @experimental
 */

/** Shared so a hook with no overlays allocates nothing per frame. */
const EMPTY_RESOURCES: Readonly<Record<string, unknown>> = {}

/** @experimental */
export interface ComposedFrameOptions {
  /** Output width in pixels — the rect the picture will be drawn into. */
  width: number
  /** Output height in pixels. */
  height: number
  /** The current decoded picture, from `useExternalTexture`. */
  image: SharedValue<SkImage | null>
  /** Crop and orientation for it, from the same hook. */
  transform: SharedValue<TextureTransformList>
  /**
   * Presentation time of the frame currently latched.
   *
   * This is the cache key. It takes a new value exactly when a new frame has
   * been latched, which is exactly when the inner `SkImage` has been replaced
   * and the picture is stale.
   */
  timestampUs: SharedValue<number>
  /**
   * The project, and the playhead to resolve it at.
   *
   * The hook is the **driver**: it resolves a scene once per latched frame and
   * hands it to the interpreter. Resolving here rather than in React is what
   * keeps seams accurate — a scene resolved at the render rate would cross a
   * seam up to a couple of hundred milliseconds late.
   *
   * `composeVideoFrame` itself never sees either of these.
   */
  project: VideoProject
  /** Project time on the UI runtime. */
  playheadUs: SharedValue<number>
  /** Animated-image schedules, keyed by overlay id. */
  animatedSchedules?: Readonly<Record<string, AnimatedFrameSchedule>>
  /** Painted by the scene's `clear` command. */
  background?: string
  /**
   * Which playlist window the latched frame came from. Negative when unknown.
   */
  windowIndex: SharedValue<number>
  /**
   * Which clip the latched frame belongs to, when the decoder can say.
   *
   * Optional because most cannot: a player reports the playlist *window* it is
   * in, and mapping that to a clip is the resolver's job, not the decoder's. An
   * adapter that does know supplies it and gets both identities checked; one
   * that does not is checked on the window alone and the outcome says
   * `unverified` rather than pretending.
   */
  clipId?: SharedValue<string>
  /** Prepared overlay resources, by id. Opaque to this package. */
  overlayResources?: Readonly<Record<string, unknown>>
  /**
   * A live gesture's placement for one overlay, or `null`.
   *
   * Handed straight to the resolver, never applied to the resolved scene: an
   * editor dragging an overlay must show it under the finger without the
   * document learning about it, and placement may only be decided in one place.
   * See `ResolveSceneOptions.overlayTransformDraft`.
   *
   * A shared value because the finger is on the UI runtime and React never sees
   * the intermediate positions.
   */
  overlayDraft?: SharedValue<OverlayTransformDraft | null>
  /**
   * What the stage is, behind the picture.
   *
   * Painted whenever the clip might not cover it — a fade, or a transform that
   * leaves canvas showing. Without it a clip fading out would dissolve into the
   * previous frame, because the canvas keeps what it last drew.
   */
  /** Renderers for the overlay types this scene uses. */
  overlayRenderers?: OverlayRegistry
  /**
   * The live surface generation, from `useVideoSurface`.
   *
   * Part of the key because a retired surface destroys the texture the recorded
   * picture's image wraps. Without it, a generation change with no new frame
   * latched would replay a picture pointing at freed memory.
   */
  surfaceGeneration?: number
}

/** @experimental */
export interface ComposedFrame {
  /**
   * The composed frame, for `<Picture>`.
   *
   * Always a picture, never null: before anything is decoded it is an **empty**
   * recording, which draws nothing and leaves the canvas showing its own
   * background — what the declarative preview did, an `<Image>` with a null
   * image drawing nothing. The empty case goes through the same recording path
   * as any other, so `composeVideoFrame` stays the only thing that decides what
   * "nothing to draw" means.
   */
  picture: SharedValue<SkPicture>
  /**
   * Pictures recorded. Each one is a canvas and a picture host object.
   *
   * Against {@link ComposedFrame.reuses} this is the allocation rate, measured
   * rather than reasoned about: the ratio is display ticks per recording, and it
   * should sit near the panel rate over the video frame rate.
   */
  recordings: SharedValue<number>
  /** Display ticks served by replaying the picture already recorded. */
  reuses: SharedValue<number>
  /**
   * Ticks where the last verified picture was held rather than replaced.
   *
   * Two causes, both meaning "what I have is better than what I could compose
   * now": a frame from the window the playhead has already left, and an active
   * overlay that cannot be measured yet. A handful at each seam is the checks
   * working; a rate that tracks the frame rate is a persistent disagreement and
   * a different fault entirely.
   */
  holds: SharedValue<number>
}

/** @experimental */
export function useComposedVideoFrame(options: ComposedFrameOptions): ComposedFrame {
  const { width, height, image, transform, timestampUs, windowIndex } = options
  const clipId = options.clipId
  const draft = options.overlayDraft
  const project = options.project
  const playheadUs = options.playheadUs
  const background = options.background
  const overlayResources = options.overlayResources ?? EMPTY_RESOURCES
  const generation = options.surfaceGeneration ?? 0
  /*
    Seeded, because `<Picture>` is committed before the first frame callback runs.

    Found on device, not here: starting this at `null` crashed the app on mount
    with `Exception in HostFunction: Invalid prop value for SkTextBlob received`
    from inside `drawPicture` — a null picture reaching RNSkia's prop reader,
    reported as the wrong type entirely. The version this replaced used a derived
    value, which React evaluates during the same commit, so the null window never
    existed and nothing suggested one would.

    The seed is recorded through `composeVideoFrame` like every other frame, so
    "nothing to draw" still has exactly one definition.
  */
  const seed = useMemo(() => {
    const first = Skia.PictureRecorder()
    const canvas = first.beginRecording(Skia.XYWHRect(0, 0, width, height))
    composeVideoFrame(canvas, {
      scene: resolveVideoScene(options.project, 0, { background: options.background }),
      resources: { video: null, overlays: {} },
      width,
      height,
    })
    return first.finishRecordingAsPicture()
    // Once, at mount. A resize re-records through the frame callback.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const picture = useSharedValue<SkPicture>(seed)
  const recorder = useSharedValue<SkPictureRecorder | null>(null)
  const recordings = useSharedValue(0)
  const reuses = useSharedValue(0)
  const holds = useSharedValue(0)
  /*
    One measurement per live overlay, for the life of the preview.

    Without it every active overlay is measured once per composed frame, which
    for text means laying out a paragraph thirty times a second to be told the
    same number. Created here rather than inside the worklet so it survives the
    callback being rebuilt when the project changes.
  */
  const overlayCache = useMemo(() => createOverlayMeasurementCache(), [])
  // What the picture currently in hand was recorded for. Size is in the key
  // because a rotation changes it without changing the timestamp.
  const forStamp = useSharedValue(Number.NaN)
  const forGeneration = useSharedValue(-1)
  const forWindow = useSharedValue(-2)
  /*
    The project itself, by reference.

    An edit can change what the composition should draw with nothing else
    moving: a paused clip faded, or moved, keeps its latched frame, its window
    and its size, and the cached picture would be replayed at the old opacity
    until the next frame arrived — which, paused, is never. The store hands out
    a new project object for every edit, so one reference comparison catches all
    of them without resolving anything a second time. Resolving the clip here to
    read its opacity would be a *second* answer to the question the composition
    exists to answer once.
  */
  const forProject = useSharedValue<VideoProject | null>(null)
  /*
    The overlay renderers' resource revisions, summed.

    Part of the key because a font arriving changes what should be on screen
    with nothing else moving: same project, same latched frame, same window,
    same size. Paused — which is most of an editor's life — no new frame would
    ever arrive to force a re-record, and the preview would keep showing text
    laid out in the font that was replaced.
  */
  const forRevision = useSharedValue(-1)
  /** The draft signature the current picture was recorded at. */
  const forDraft = useSharedValue(0)
  /** The animated frame-index signature the picture was recorded at. */
  const forAnimatedFrame = useSharedValue(-1)
  // Hoisted so the worklet captures a value, not a member access.
  const renderers = options.overlayRenderers

  const forWidth = useSharedValue(-1)
  const forHeight = useSharedValue(-1)

  useFrameCallback(() => {
    'worklet'
    const source = {
      image: image.value,
      transform: transform.value,
      windowIndex: windowIndex.value,
      clipId: clipId ? clipId.value : '',
    }
    // Before the first latch there is nothing to draw, and `-1` is a stamp no
    // frame has — so the empty picture is recorded once and then reused like any
    // other, rather than being re-recorded on every tick of a black preview.
    let overlayRevision = 0
    if (renderers !== undefined) {
      const list = renderers.renderers
      for (let i = 0; i < list.length; i += 1) overlayRevision += revisionOf(list[i]!)
    }
    const drawable = source.image !== null && source.transform.length > 0
    const stamp = drawable ? timestampUs.value : -1

    /*
      The draft belongs in the cache key.

      A drag happens on a paused preview, so the latched frame's timestamp does
      not move and every other term is unchanged — the picture would be reused
      and the overlay would sit still under the finger until release. Reduced to
      one number so the comparison stays a scalar.
    */
    const live = draft === undefined ? null : draft.value
    let draftKey = 0
    if (live !== null) {
      const t = live.transform
      draftKey = t.x * 7919 + t.y * 104729 + t.scale * 1299709 + t.rotation * 15485863 + 1
    }

    /*
      Animated overlays change while the latched video frame does not.

      The picture key therefore includes the selected frame index for every
      animated schedule. It advances only when a frame boundary is crossed, so
      static projects keep their old reuse behaviour exactly.
    */
    const animatedFrameKey = animatedFrameSignature(
      options.animatedSchedules,
      project.overlays,
      Math.round(playheadUs.value),
    )

    if (
      picture.value !== null &&
      stamp === forStamp.value &&
      generation === forGeneration.value &&
      source.windowIndex === forWindow.value &&
      project === forProject.value &&
      overlayRevision === forRevision.value &&
      draftKey === forDraft.value &&
      animatedFrameKey === forAnimatedFrame.value &&
      width === forWidth.value &&
      height === forHeight.value
    ) {
      // Same latched frame, same surface, same size — so the picture is
      // unchanged *and* so is the texture it samples. Nothing to redraw.
      reuses.value += 1
      return
    }

    if (recorder.value === null) recorder.value = Skia.PictureRecorder()
    const canvas = recorder.value.beginRecording(Skia.XYWHRect(0, 0, width, height))
    // Resolved here, once per recorded frame: the interpreter is handed a
    // scene and never a project.
    const outcome = composeVideoFrame(canvas, {
      scene: resolveVideoScene(project, playheadUs.value, {
        background,
        // `undefined` when nothing is being dragged, which is every frame of an
        // ordinary preview and every frame of an export.
        overlayTransformDraft: live === null ? undefined : live,
        animatedSchedules: options.animatedSchedules,
      }),
      resources: { video: source, overlays: overlayResources },
      width,
      height,
      overlays: renderers,
      overlayCache,
      /*
        Made here, inside the worklet, and only called when a clip is at partial
        opacity — which most projects never are, so full-opacity compositions
        still pass `null` and keep the draw byte-for-byte what it was.

        Defined inline rather than hoisted: a function created on the JS runtime
        and handed to a worklet through a shared value is not callable there.
        That failed on device as `undefined is not a function` raised inside
        `composeVideoFrame`, which is a confusing place to look for a factory
        that was built somewhere else entirely.
      */
      makePaint: () => Skia.Paint(),
    })
    const drawn = recorder.value.finishRecordingAsPicture()
    if (outcome === 'mismatch' || outcome === 'overlay-pending' || outcome === 'missing-video') {
      /*
        A frame from the window the playhead has already left.

        The picture is deliberately *not* swapped: the canvas keeps the last
        good composition rather than going black for a tick, and — the point of
        the check — clip B's transform is never applied to clip A's pixels. The
        key is left unset too, so the next tick tries again instead of caching
        the refusal.

        A pending overlay is held for the same reason and with the same effect:
        a font still resolving would otherwise show a frame missing something
        the timeline says is on screen, for as long as it took to load.

        The recording is still *finished* before being thrown away. Leaving a
        recorder mid-recording and calling `beginRecording` on it again next
        tick leaks the open display list, and the empty picture costs nothing.
      */
      holds.value += 1
      return
    }
    picture.value = drawn
    forStamp.value = stamp
    forGeneration.value = generation
    forWindow.value = source.windowIndex
    forProject.value = project
    forRevision.value = overlayRevision
    forDraft.value = draftKey
    forAnimatedFrame.value = animatedFrameKey
    forWidth.value = width
    forHeight.value = height
    recordings.value += 1
  }, true)

  return { picture, recordings, reuses, holds }
}
