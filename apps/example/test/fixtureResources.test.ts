import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  FIXTURE_FILES,
  EDITOR_FIXTURE_FILES,
  fixtureSourceDir,
  fixtureUri,
  rawResourceDir,
} from '../plugins/withVideoFixtures/fixtures.js'

/**
 * The fixtures have to be in the artefact, not merely in the repository.
 *
 * They used to live only in `android/app/src/main/res/raw` — generated,
 * git-ignored, and deleted by `expo prebuild --clean`. Every fixture URI then
 * resolved to nothing: the playlist loaded two windows and decoded neither,
 * reporting `ERROR_CODE_IO_FILE_NOT_FOUND`. The document was correct and the
 * media was absent, which on screen is indistinguishable from a playback bug.
 *
 * So there are three separate things to check, and only the third is about the
 * device: the source exists, the generated project has it, and **the packaged
 * APK contains it**. The first two can both pass while the third fails.
 */

const ROOT = join(__dirname, '..')
const APK = join(ROOT, 'android', 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk')

describe('the fixture sources are tracked', () => {
  it('exists for every declared fixture', () => {
    for (const name of FIXTURE_FILES) {
      const file = join(fixtureSourceDir(ROOT), name)
      expect(existsSync(file), `${name} missing from apps/example/fixtures`).toBe(true)
      // A zero-byte file would copy and package happily and decode to nothing.
      expect(statSync(file).size).toBeGreaterThan(1000)
    }
  })

  it('starts with an MP4 container, not a placeholder', () => {
    // `ftyp` at offset 4. A text file named `.mp4` passes every path check and
    // fails only in the decoder, on a device.
    for (const name of FIXTURE_FILES) {
      const head = readFileSync(join(fixtureSourceDir(ROOT), name)).subarray(4, 8).toString()
      expect(head).toBe('ftyp')
    }
  })

  it('uses names Android can turn into resource identifiers', () => {
    // The filename *is* the identifier, and the alphabet is [a-z0-9_].
    for (const name of FIXTURE_FILES) {
      expect(name).toMatch(/^[a-z0-9_]+\.mp4$/)
    }
  })

  it('derives the URI the app uses from the same names', () => {
    expect(fixtureUri('dev.pictor.example', 'clipa.mp4')).toBe(
      'android.resource://dev.pictor.example/raw/clipa',
    )
  })

  it('matches the URIs the editor screen actually requests', () => {
    // The screen and the plugin must name the same files. They were different
    // once — the screen asked for `quad0`, which no longer existed.
    const screen = readFileSync(join(ROOT, 'src', 'screens', 'ReelsEditor.tsx'), 'utf8')
    // Editor fixtures only. The gate fixtures are packaged and decoded but
    // never composed, so the screen has no reason to name them.
    for (const name of EDITOR_FIXTURE_FILES) {
      expect(screen).toContain(fixtureUri('dev.pictor.example', name))
    }
  })
})

describe('the generated project carries them', () => {
  const raw = rawResourceDir(join(ROOT, 'android'))
  const generated = existsSync(raw)
  const describeGenerated = generated ? it : it.skip

  describeGenerated('has every fixture in res/raw', () => {
    for (const name of FIXTURE_FILES) {
      expect(existsSync(join(raw, name)), `${name} missing from res/raw`).toBe(true)
    }
  })
})

describe('the packaged APK carries them', () => {
  const built = existsSync(APK)
  const describeBuilt = built ? it : it.skip

  /**
   * Release builds rename resources.
   *
   * `res/raw/clipa.mp4` is packaged as something like `res/tr.mp4`: resource
   * shrinking rewrites the paths, and the identifier survives only in the
   * compiled table. So the check is by **size**, which is preserved exactly —
   * looking for the original path finds nothing and would read as "the fixture
   * is missing" on a build where it is present. That is the mistake this test
   * made on its first run.
   */
  const packagedSizes = () => {
    const listing = execFileSync('unzip', ['-l', APK], { encoding: 'utf8', maxBuffer: 32e6 })
    return listing
      .split('\n')
      .filter((line) => /\.mp4\s*$/.test(line))
      .map((line) => Number(line.trim().split(/\s+/)[0]))
      .filter((size) => Number.isFinite(size))
  }

  describeBuilt('packages a resource of the exact size of every fixture', () => {
    const sizes = packagedSizes()
    for (const name of FIXTURE_FILES) {
      const expected = statSync(join(fixtureSourceDir(ROOT), name)).size
      expect(sizes, `no packaged .mp4 matches ${name} (${expected} bytes)`).toContain(expected)
    }
  })

  describeBuilt('packages one resource per fixture and no more', () => {
    // A stale copy left behind by an earlier layout would show up as an extra
    // entry, and the app would be one rename away from loading the wrong file.
    expect(packagedSizes()).toHaveLength(FIXTURE_FILES.length)
  })
})
