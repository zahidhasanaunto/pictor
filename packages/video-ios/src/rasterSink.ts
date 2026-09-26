import { nativeVideoIos } from './native'

/**
 * Where overlay rasters go on iOS.
 *
 * The counterpart to `@pictor-sdk/video-android`'s sink and the same bargain: a
 * host supplies bytes and never a destination, so it takes on no filesystem
 * dependency to put text in a video. The renderer hands over raw RGBA8888 —
 * premultiplied, sRGB — and these files are read back at export time as
 * `CGImage`s with no encode or decode in between, so the pixels Skia drew are
 * the pixels that reach the frame.
 *
 * Files live in the app's temporary directory and are working files, not
 * results: the exporter removes them on every outcome.
 *
 * @experimental
 */
export interface IosRasterSink {
  stage(
    bytes: Uint8Array,
    meta: {
      overlayId: string
      resourceId: string
      rasterWidth: number
      rasterHeight: number
    },
  ): { file: string; byteLength: number; checksum: number }
  remove(file: string): void
}

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

/**
 * Bytes to base64, without a dependency.
 *
 * `btoa` is not reliably present in a React Native runtime, and the two
 * polyfills that are go through a string of char codes — which for a megabyte
 * of pixels is the expensive part. This reads three bytes at a time and builds
 * the result in chunks, so nothing holds a per-byte intermediate.
 */
function toBase64(bytes: Uint8Array): string {
  const parts: string[] = []
  let chunk = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]!
    const b = i + 1 < bytes.length ? bytes[i + 1]! : 0
    const c = i + 2 < bytes.length ? bytes[i + 2]! : 0
    chunk +=
      ALPHABET[a >> 2]! +
      ALPHABET[((a & 3) << 4) | (b >> 4)]! +
      (i + 1 < bytes.length ? ALPHABET[((b & 15) << 2) | (c >> 6)]! : '=') +
      (i + 2 < bytes.length ? ALPHABET[c & 63]! : '=')
    if (chunk.length >= 16_384) {
      parts.push(chunk)
      chunk = ''
    }
  }
  if (chunk.length > 0) parts.push(chunk)
  return parts.join('')
}

/**
 * FNV-1a over the raster.
 *
 * Only ever compared against itself: `prepareProgramOverlayExports` uses it to
 * notice that the same overlay staged twice produced different pixels. It is
 * not a checksum of the file on disk and is not security-relevant.
 */
function checksumOf(bytes: Uint8Array): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < bytes.length; i += 1) {
    hash ^= bytes[i]!
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash
}

/** @experimental */
export function createIosRasterSink(): IosRasterSink {
  return {
    stage(bytes, meta) {
      const native = nativeVideoIos()
      if (!native) throw new Error('the PictorVideoIos native module is not installed')
      const file = native.stageRaster(
        toBase64(bytes),
        `${meta.overlayId}-${meta.rasterWidth}x${meta.rasterHeight}`,
      )
      // Throwing is a legitimate answer here: the caller turns it into an
      // `invalid` preparation rather than exporting a video with no text in it.
      if (!file) throw new Error(`the raster for ${meta.overlayId} could not be staged`)
      return { file, byteLength: bytes.length, checksum: checksumOf(bytes) }
    },
    remove(file) {
      nativeVideoIos()?.removeRaster(file)
    },
  }
}
