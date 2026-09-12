import * as ImagePicker from 'expo-image-picker'
import type { PickerLaunch } from './pickVideos'

/**
 * `expo-image-picker`, bound once at module initialisation.
 *
 * ## Why this file exists
 *
 * The picker used to be imported inside the press handler, which read as the
 * careful thing to do: a missing native module would then surface as a message
 * on the button rather than a crash naming React at import time. On a Pixel 7 it
 * failed every time, before any system UI appeared and before the project was
 * touched:
 *
 * ```
 * IllegalStateException: Attempting to launch an unregistered
 * ActivityResultLauncher with ImageLibraryContract
 * ```
 *
 * Expo's Android modules register their `ActivityResultLauncher` through
 * `registerForActivityResult`, and Android only permits that **before the
 * Activity reaches RESUMED**. Importing the module from a press handler creates
 * it long after that, so its launcher is never registered and the first launch
 * throws. No amount of retrying, waiting, or restarting changes it: an
 * unregistered launcher cannot become registered later, and a `catch` around it
 * would only hide a button that can never work.
 *
 * So the module is imported at the top of a file that the entry reaches
 * statically. It is created while the bundle evaluates, during Activity
 * startup, which is inside the window where registration is allowed.
 *
 * ## Why the dependency stops here
 *
 * `expo-image-picker` is the **host's** choice. No `@pictor-sdk/*` package may
 * depend on it, and `createVideoPicker` takes the launch function as an
 * argument, so the library boundary stays a plain structural type and a test can
 * supply its own.
 */

type Exports = {
  launchImageLibraryAsync?: unknown
  default?: { launchImageLibraryAsync?: unknown }
}

/*
  Both shapes, resolved once.

  Metro's interop for a CommonJS-compiled ESM module sometimes puts the exports
  under `default`, and the difference between the two is a working button and an
  error message — not something to leave to luck. Checked here, at startup,
  rather than on every press.
*/
const exports_ = ImagePicker as Exports
const resolved =
  typeof exports_.launchImageLibraryAsync === 'function'
    ? exports_.launchImageLibraryAsync
    : typeof exports_.default?.launchImageLibraryAsync === 'function'
      ? exports_.default.launchImageLibraryAsync
      : null

/**
 * The platform call, or `null` if this build has no usable picker.
 *
 * `null` rather than a throw: a missing picker disables one button, and taking
 * down the screen that hosts it would be a worse answer to the same problem.
 */
export const launchImageLibrary: PickerLaunch | null = resolved as PickerLaunch | null

/** Why the picker is unusable, when it is. */
export const imagePickerUnavailable: string | null = resolved
  ? null
  : 'expo-image-picker has no launchImageLibraryAsync'
