import { Skia, type SkImage, type SkPicture } from '@shopify/react-native-skia'
import { useDerivedValue, type SharedValue } from 'react-native-reanimated'
import { composeVideoFrame } from './composeFrame'
import type { TextureTransformList } from './textureMatrix'

/**
 * Preview's end of the single composition path.
 *
 * Records {@link composeVideoFrame} into an `SkPicture` once per display frame,
 * for a `<Picture>` to draw. An exporter will call the same function against a
 * different canvas; **this hook adds no drawing of its own**, and if it ever
 * does, preview and export have diverged and the invariant is gone.
 *
 * ## Why a hook, and why here
 *
 * The recording runs in a worklet, and a worklet-marked function imported across
 * a package boundary is not linked at the call site — it fails at runtime with
 * "undefined is not a function". So everything that must run on the UI runtime
 * stays inside this package and is reached through a hook, exactly as
 * `useExternalTexture` does and for the same reason.
 *
 * That is also why the recorder is opened here by hand rather than through
 * RNSkia's `createPicture`, which is itself a worklet-marked export of another
 * package. `Skia` is a host object, not a worklet, so capturing it is safe.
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
   * Two roles. It is the timeline instant handed to the composition, and it is
   * what makes this derived value re-run: it takes a distinct number per frame,
   * so the recording follows the video rather than the React render.
   */
  timestampUs: SharedValue<number>
}

/**
 * The composed frame, as a picture ready for `<Picture>`.
 *
 * Always a picture, never null: before anything is decoded it is an **empty**
 * recording, which draws nothing and leaves the canvas showing its own
 * background. That is what the declarative preview did too — an `<Image>` with a
 * null image drew nothing — so the empty case is preserved rather than
 * reinvented, and `composeVideoFrame` is left to decide what "nothing to draw"
 * means rather than having the answer duplicated here.
 *
 * @experimental
 */
export function useComposedVideoFrame(options: ComposedFrameOptions): SharedValue<SkPicture> {
  const { width, height, image, transform, timestampUs } = options
  return useDerivedValue<SkPicture>(() => {
    'worklet'
    const recorder = Skia.PictureRecorder()
    const canvas = recorder.beginRecording(Skia.XYWHRect(0, 0, width, height))
    composeVideoFrame(canvas, {
      timeUs: timestampUs.value,
      width,
      height,
      source: { image: image.value, transform: transform.value },
    })
    return recorder.finishRecordingAsPicture()
  })
}
