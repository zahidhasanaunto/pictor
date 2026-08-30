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
  useExternalTexture,
  SampleField,
  type FrameTimings,
  type ExternalTextureFrame,
  type ExternalTextureOptions,
  type ExternalTextureSurface,
} from './useExternalTexture'

export {
  externalTextureInfo,
  textureTransform,
  GL_NOT_PROTECTED,
  GL_RGBA8,
  GL_TEXTURE_2D,
  GL_TEXTURE_EXTERNAL_OES,
  type ExternalTextureInfo,
  type TextureTransform,
} from './externalTexture'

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
