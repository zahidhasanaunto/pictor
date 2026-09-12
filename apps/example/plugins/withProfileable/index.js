const { withAndroidManifest } = require('expo/config-plugins')

const { applyProfileable } = require('./applyProfileable')

/**
 * Mark the example app profileable by shell tools.
 *
 * **This belongs to the example, not to Pictor.** It is not required at
 * runtime: nothing in the adapter, the renderer or the timeline reads it, and an
 * app without it behaves identically. It exists so Perfetto can attach to a
 * *release* build — debug builds are profileable already, and every frame-timing,
 * heap and jank number in this repo was measured on a release APK, because a
 * debug build's numbers describe a debug build.
 *
 * A library must not add it. `<profileable android:shell="true"/>` lets any
 * shell user on the device profile the process, which is a reasonable trade for
 * a demo app on a developer's desk and not one to make on a consumer's behalf.
 * Keeping it here means installing `@pictor-sdk/video-android` cannot introduce it.
 *
 * @type {import('expo/config-plugins').ConfigPlugin}
 */
const withProfileable = (config) =>
  withAndroidManifest(config, (manifest) => {
    manifest.modResults = applyProfileable(manifest.modResults)
    return manifest
  })

module.exports = withProfileable
