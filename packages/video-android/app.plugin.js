// `@expo/config-plugins`, not `expo/config-plugins`. The two are the same
// module, but the `expo/` alias only resolves from a directory that has `expo`
// in its own resolution path — which a package inside a pnpm workspace, or
// inside a consumer's strict node_modules, does not. It is declared as an
// optional peer for the same reason: a host that never prebuilds does not need
// it, and a host that does already has it through `expo`.
const { createRunOncePlugin, withGradleProperties } = require('@expo/config-plugins')

const pkg = require('./package.json')
const { MIN_SDK_VERSION, withMinSdkVersion } = require('./plugin/gradleProperties')

/**
 * The build settings this adapter needs, applied by prebuild rather than by hand.
 *
 * Installing `@pictor-sdk/video-android` raises a host's `minSdkVersion`, and there
 * is exactly one honest place to say so: here. The alternative — editing
 * `android/gradle.properties` after prebuilding — survives until the next
 * `expo prebuild --clean`, and then the build fails somewhere that does not
 * mention this package.
 *
 * ## What it does not do
 *
 * No manifest changes. The adapter needs no permission: it opens whatever URI
 * the host hands it, and a host that reads from the gallery is responsible for
 * its own access. Adding `READ_MEDIA_VIDEO` here would give every consumer a
 * permission most of them do not want, to support a case none of them asked
 * for. Nothing about the surface, the decoder or the external texture needs a
 * manifest entry either.
 *
 * `createRunOncePlugin` means a host that both installs the package and lists it
 * in `plugins` gets it applied once, not twice.
 *
 * @type {import('@expo/config-plugins').ConfigPlugin<{ minSdkVersion?: number } | void>}
 */
const withPictorVideoAndroid = (config, props) => {
  const required = props && props.minSdkVersion ? props.minSdkVersion : MIN_SDK_VERSION
  return withGradleProperties(config, (gradle) => {
    gradle.modResults = withMinSdkVersion(gradle.modResults, required)
    return gradle
  })
}

module.exports = createRunOncePlugin(withPictorVideoAndroid, pkg.name, pkg.version)
