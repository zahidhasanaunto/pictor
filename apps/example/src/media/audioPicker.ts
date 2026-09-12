import * as DocumentPicker from 'expo-document-picker'
import type { AudioPickerLaunch } from './pickAudio'

/**
 * `expo-document-picker`, bound once at module initialisation.
 *
 * The same rule as `imagePicker.ts`, for the same reason. Expo's Android
 * modules register their `ActivityResultLauncher` through
 * `registerForActivityResult`, and Android only permits that **before the
 * Activity reaches RESUMED**. A module imported from a press handler is created
 * far too late, its launcher is never registered, and the first launch throws
 * `IllegalStateException: Attempting to launch an unregistered
 * ActivityResultLauncher` — every time, unrecoverably. So this file is reached
 * statically from the entry and the module is created while the bundle
 * evaluates.
 *
 * ## Why the dependency stops here
 *
 * `expo-document-picker` is the **host's** choice. No `@pictor-sdk/*` package
 * depends on it: `createAudioPicker` takes the launch function as an argument,
 * so the library boundary stays a plain structural type and a test can supply
 * its own.
 */

type Exports = {
  getDocumentAsync?: unknown
  default?: { getDocumentAsync?: unknown }
}

/*
  Both shapes, resolved once.

  Metro's interop for a CommonJS-compiled ESM module sometimes puts the exports
  under `default`. The difference is a working button and an error message, so
  it is settled at startup rather than left to luck on every press.
*/
const exports_ = DocumentPicker as Exports
const resolved =
  typeof exports_.getDocumentAsync === 'function'
    ? exports_.getDocumentAsync
    : typeof exports_.default?.getDocumentAsync === 'function'
      ? exports_.default.getDocumentAsync
      : null

/**
 * The platform call, or `null` if this build has no usable picker.
 *
 * `null` rather than a throw: a missing picker disables one button, and taking
 * down the screen that hosts it would be a worse answer to the same problem.
 */
export const launchAudioLibrary: AudioPickerLaunch | null = resolved as AudioPickerLaunch | null

/** Why the audio picker is unusable, when it is. */
export const audioPickerUnavailable: string | null = resolved
  ? null
  : 'expo-document-picker has no getDocumentAsync'
