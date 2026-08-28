import * as ImagePicker from 'expo-image-picker'

export interface PickedPhoto {
  uri: string
  width: number
  height: number
}

/**
 * Picker options that avoid Expo's raw HEIF pass-through.
 *
 * This forces transcoding for the image inputs Expo can re-encode; it is not a
 * guarantee that every provider asset can be fetched, decoded or transcoded.
 * A source that still fails surfaces through `<Editor onError>` as an
 * `AssetLoadError` rather than a blank canvas.
 *
 * DECISION: normalizing picked media is the **host app's** job, not Pictor's.
 * Pictor ships zero native code (CLAUDE.md invariant 4), so it cannot
 * transcode; it decodes whatever bytes the platform Skia build understands.
 * Acquisition and transcoding therefore live here, in the example, exactly
 * where a real consumer would put them.
 *
 * `quality` must be strictly below 1. At exactly 1 both Expo platforms take a
 * raw pass-through path and hand back the original bytes:
 *
 * - Android (`MediaHandler.kt`) selects `RawImageExporter`, which byte-copies
 *   the source. The cache file is still *named* from the source MIME type, and
 *   HEIF/HEIC falls through to `.jpeg` — so a Google Photos HEIC arrives as
 *   HEIF bytes in a file called `.jpeg`, which Skia cannot decode. Anything
 *   below 1 uses `CompressionImageExporter`, which decodes to a Bitmap and
 *   re-encodes as a real JPEG.
 * - iOS (`ImageUtils.swift`) short-circuits with "for uncropped, maximum
 *   quality image we can just pass through the raw data", which can likewise be
 *   HEIC. Below 1 it goes through `jpegData(compressionQuality:)`.
 *
 * 0.99 keeps effectively all the quality while forcing a genuine JPEG on both.
 * Base64 is deliberately avoided — a full-resolution photo as a data URI costs
 * far more memory than a file URI.
 */
export const PHOTO_PICKER_OPTIONS: ImagePicker.ImagePickerOptions = {
  mediaTypes: 'images',
  quality: 0.99,
}

/**
 * Several photos at once, for the Story add-photo tool.
 *
 * Deliberately built on the same `PHOTO_PICKER_OPTIONS` as the single picker
 * above — the `quality: 0.99` normalization is the whole reason those options
 * exist, and duplicating them here is how one of the two copies eventually
 * stops transcoding HEIC.
 *
 * Returns `null` when the user cancels, which the library treats as "add
 * nothing".
 */
export async function pickImages(): Promise<readonly PickedPhoto[] | null> {
  const result = await ImagePicker.launchImageLibraryAsync({
    ...PHOTO_PICKER_OPTIONS,
    allowsMultipleSelection: true,
  })
  if (result.canceled || !result.assets?.length) return null
  return result.assets.map((asset) => ({
    uri: asset.uri,
    width: asset.width,
    height: asset.height,
  }))
}

export async function pickPhoto(): Promise<PickedPhoto | null> {
  // No runtime permission request: launchImageLibraryAsync goes through the
  // system photo picker, which grants access to just the chosen item. Asking
  // for the legacy media-library permission would show an obsolete prompt and
  // is a no-op on Android 13+.
  const result = await ImagePicker.launchImageLibraryAsync(PHOTO_PICKER_OPTIONS)
  const asset = result.assets?.[0]
  if (result.canceled || !asset) return null
  return { uri: asset.uri, width: asset.width, height: asset.height }
}
