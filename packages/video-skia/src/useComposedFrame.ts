import {
  Skia,
  type SkColor,
  type SkImage,
  type SkPicture,
  type SkPictureRecorder,
} from '@shopify/react-native-skia'
import { useMemo } from 'react'
import { useFrameCallback, useSharedValue, type SharedValue } from 'react-native-reanimated'
import type { VideoProject } from '@pictor/video-core'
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
   * The project. Handed to the composition, which resolves the scene from it.
   */
  project: VideoProject
  /**
   * The timeline position, in project microseconds, as the UI runtime sees it.
   *
   * Not the frame's presentation timestamp: `activeAt` asks a question about the
   * *timeline*, and a decoder's PTS is a question about a source.
   */
  playheadUs: SharedValue<number>
  /**
   * Which playlist window the latched frame came from. Negative when unknown.
   */
  windowIndex: SharedValue<number>
  /**
   * What the stage is, behind the picture.
   *
   * Painted whenever the clip might not cover it — a fade, or a transform that
   * leaves canvas showing. Without it a clip fading out would dissolve into the
   * previous frame, because the canvas keeps what it last drew.
   */
  background?: SkColor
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
   * Frames refused because they came from another clip's window.
   *
   * A handful at each seam is the check working. A rate that tracks the frame
   * rate means the window signal and the playhead disagree persistently, which
   * is a different fault entirely and one this counter exists to tell apart.
   */
  mismatches: SharedValue<number>
}

/** @experimental */
export function useComposedVideoFrame(options: ComposedFrameOptions): ComposedFrame {
  const { width, height, image, transform, timestampUs, playheadUs, windowIndex } = options
  const project = options.project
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
      timeUs: -1,
      width,
      height,
      source: { image: null, transform: [], windowIndex: -1 },
      project: options.project,
      background: options.background,
    })
    return first.finishRecordingAsPicture()
    // Once, at mount. A resize re-records through the frame callback.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const picture = useSharedValue<SkPicture>(seed)
  const recorder = useSharedValue<SkPictureRecorder | null>(null)
  const recordings = useSharedValue(0)
  const reuses = useSharedValue(0)
  const mismatches = useSharedValue(0)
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
  // Hoisted so the worklet captures a value, not a member access.
  const background = options.background

  const forWidth = useSharedValue(-1)
  const forHeight = useSharedValue(-1)

  useFrameCallback(() => {
    'worklet'
    const source = {
      image: image.value,
      transform: transform.value,
      windowIndex: windowIndex.value,
    }
    // Before the first latch there is nothing to draw, and `-1` is a stamp no
    // frame has — so the empty picture is recorded once and then reused like any
    // other, rather than being re-recorded on every tick of a black preview.
    const drawable = source.image !== null && source.transform.length > 0
    const stamp = drawable ? timestampUs.value : -1

    if (
      picture.value !== null &&
      stamp === forStamp.value &&
      generation === forGeneration.value &&
      source.windowIndex === forWindow.value &&
      project === forProject.value &&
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
    const outcome = composeVideoFrame(canvas, {
      project,
      timeUs: playheadUs.value,
      width,
      height,
      source,
      background,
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
    if (outcome === 'mismatch') {
      /*
        A frame from the window the playhead has already left.

        The picture is deliberately *not* swapped: the canvas keeps the last
        good composition rather than going black for a tick, and — the point of
        the check — clip B's transform is never applied to clip A's pixels. The
        key is left unset too, so the next tick tries again instead of caching
        the refusal.

        The recording is still *finished* before being thrown away. Leaving a
        recorder mid-recording and calling `beginRecording` on it again next
        tick leaks the open display list, and the empty picture costs nothing.
      */
      mismatches.value += 1
      return
    }
    picture.value = drawn
    forStamp.value = stamp
    forGeneration.value = generation
    forWindow.value = source.windowIndex
    forProject.value = project
    forWidth.value = width
    forHeight.value = height
    recordings.value += 1
  }, true)

  return { picture, recordings, reuses, mismatches }
}
