const path = require('path')

/**
 * The fixture media, and where it lives on either side of a prebuild.
 *
 * Separate from the plugin so a test can assert the same names the copy uses,
 * without loading `expo/config-plugins` — which only resolves inside a prebuild.
 *
 * The names are lowercase because an Android resource identifier is the
 * filename, and the identifier alphabet is `[a-z0-9_]`. `clipa.mp4` is
 * therefore `android.resource://<package>/raw/clipa`.
 */
const FIXTURE_FILES = ['clipa.mp4', 'clipb.mp4']

/** Tracked source, which survives `expo prebuild --clean`. */
const fixtureSourceDir = (projectRoot) => path.join(projectRoot, 'fixtures')

/** Generated destination, which does not. */
const rawResourceDir = (platformProjectRoot) =>
  path.join(platformProjectRoot, 'app', 'src', 'main', 'res', 'raw')

/** The URI a resource name resolves to at runtime. */
const fixtureUri = (packageName, file) =>
  `android.resource://${packageName}/raw/${file.replace(/\.[^.]+$/, '')}`

module.exports = { FIXTURE_FILES, fixtureSourceDir, rawResourceDir, fixtureUri }
