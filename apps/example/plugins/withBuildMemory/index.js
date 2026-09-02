const fs = require('fs')
const path = require('path')

const { withDangerousMod } = require('expo/config-plugins')

const { applyBuildMemoryText } = require('./applyBuildMemory')

/**
 * Raise the Gradle daemon's heap so the release lint gate can complete.
 *
 * See `applyBuildMemory.js` for the diagnosis. In short: the generated 2 GB heap
 * plus `org.gradle.parallel=true` across roughly fifteen Android modules puts
 * the daemon into continuous GC during `lintVitalAnalyzeRelease`, which reads as
 * a hung build sitting at 0.5% CPU.
 *
 * `withDangerousMod` rather than `withGradleProperties`, and the reason is
 * measured rather than assumed: the typed modifier ran without error and the
 * value was still `-Xmx2048m` afterwards, on a `--clean` prebuild — Expo's own
 * handling of this file lands after user plugins and takes the template's value.
 * A dangerous mod runs last, so it is the one that wins. The work is a
 * line-level rewrite of one property, which is about as safe as a dangerous mod
 * gets.
 *
 * Example-only. A library must not dictate a consumer's build memory, and this
 * number suits the machine the device gates run on.
 *
 * @type {import('expo/config-plugins').ConfigPlugin}
 */
const withBuildMemory = (config) =>
  withDangerousMod(config, [
    'android',
    (cfg) => {
      const file = path.join(cfg.modRequest.platformProjectRoot, 'gradle.properties')
      if (!fs.existsSync(file)) {
        // Loud rather than silent: a missing file here means the project layout
        // changed, and quietly doing nothing would hand back the stalling build.
        throw new Error(`withBuildMemory: ${file} is missing.`)
      }
      fs.writeFileSync(file, applyBuildMemoryText(fs.readFileSync(file, 'utf8')), 'utf8')
      return cfg
    },
  ])

module.exports = withBuildMemory
