const fs = require('fs')
const path = require('path')

const { withDangerousMod } = require('expo/config-plugins')

const { FIXTURE_FILES, fixtureSourceDir, rawResourceDir } = require('./fixtures')

/**
 * Copy the video fixtures into `res/raw` on every prebuild.
 *
 * They used to live only in `android/app/src/main/res/raw`, which is generated
 * and git-ignored. `expo prebuild --clean` deleted them, and every fixture URI
 * in the app then resolved to nothing —
 * `ERROR_CODE_IO_FILE_NOT_FOUND: Source error`, with a playlist that loaded two
 * windows and decoded neither. The document was right and the media was absent,
 * which reads as a playback bug rather than a missing file.
 *
 * The fixtures are now tracked under `apps/example/fixtures` and copied in by
 * this plugin, so a regenerated project has them. `withDangerousMod` because
 * there is no typed modifier for arbitrary Android resources; the work is a file
 * copy, which is about as safe as a dangerous mod gets.
 *
 * Android resource names allow only lowercase letters, digits and underscores,
 * and the filename becomes the identifier — `clipa.mp4` is
 * `android.resource://<package>/raw/clipa`. That constraint is why the tracked
 * names are already lowercase rather than being renamed on the way in.
 *
 * @type {import('@expo/config-plugins').ConfigPlugin}
 */
const withVideoFixtures = (config) =>
  withDangerousMod(config, [
    'android',
    (cfg) => {
      const projectRoot = cfg.modRequest.projectRoot
      const target = rawResourceDir(cfg.modRequest.platformProjectRoot)
      fs.mkdirSync(target, { recursive: true })

      for (const name of FIXTURE_FILES) {
        const from = path.join(fixtureSourceDir(projectRoot), name)
        if (!fs.existsSync(from)) {
          // Loud rather than silent: a missing fixture is a broken gate, and
          // discovering it on a device costs a build cycle and a person's time.
          throw new Error(
            `withVideoFixtures: ${from} is missing. Fixtures are tracked in ` +
              `apps/example/fixtures and copied into res/raw at prebuild.`,
          )
        }
        fs.copyFileSync(from, path.join(target, name))
      }
      return cfg
    },
  ])

module.exports = withVideoFixtures
