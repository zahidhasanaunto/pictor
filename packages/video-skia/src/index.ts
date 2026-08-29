/**
 * `@pictor/video-skia` — time-aware Skia presentation for Pictor video.
 *
 * Zero native code. It converts the native-buffer descriptors the Android
 * adapter publishes into `SkImage`s and owns their lifetime; decoding, the
 * audio clock and the ready queue belong to `@pictor/video-android`, and this
 * package never reaches for them.
 *
 * @experimental Every export here may change before 1.0.
 */
export { useVideoFrame, type VideoFrame } from './useVideoFrame'

export {
  cacheSize,
  createFrameCache,
  disposeAll,
  imageFor,
  type Disposable,
  type FrameCache,
} from './frameCache'

export {
  releaseDisplayed,
  replaceDisplayed,
  type Displayed,
  type Replacement,
} from './lifetime'
