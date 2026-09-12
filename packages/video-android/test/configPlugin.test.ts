import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  MIN_SDK_KEY,
  MIN_SDK_VERSION,
  readMinSdkVersion,
  withMinSdkVersion,
  type GradleProperty,
} from '../plugin/gradleProperties.js'

/**
 * A clean prebuild must not be able to drop the adapter's build settings.
 *
 * This existed as a hand edit to `android/gradle.properties` for a while, in a
 * directory that is generated and git-ignored. It worked until someone ran
 * `expo prebuild --clean`, at which point the adapter failed to build with an
 * error naming the Android Gradle Plugin rather than this package. The plugin is
 * the fix; these tests are what stop it regressing into a hand edit again.
 */

type Property = GradleProperty

const DEFAULTS: Property[] = [
  { type: 'comment', value: 'Project-wide Gradle settings.' },
  { type: 'property', key: 'android.useAndroidX', value: 'true' },
  { type: 'property', key: 'newArchEnabled', value: 'true' },
  { type: 'empty' },
]

describe('the adapter minimum SDK survives a clean prebuild', () => {
  it('is added to a freshly generated properties file', () => {
    // The exact scenario: prebuild writes the template, which has no
    // `android.minSdkVersion` at all, and the plugin runs over it.
    const applied = withMinSdkVersion(DEFAULTS)
    expect(readMinSdkVersion(applied)).toBe(MIN_SDK_VERSION)
    expect(readMinSdkVersion(DEFAULTS)).toBeNull()
  })

  it('leaves everything else in the file untouched and in order', () => {
    const applied = withMinSdkVersion(DEFAULTS)
    expect(applied.slice(0, DEFAULTS.length)).toEqual(DEFAULTS)
    expect(applied).toHaveLength(DEFAULTS.length + 1)
  })

  it('does not mutate the list it was given', () => {
    const input = [...DEFAULTS]
    withMinSdkVersion(input)
    expect(input).toEqual(DEFAULTS)
  })

  it('is idempotent, so running the plugin twice writes one entry', () => {
    const once = withMinSdkVersion(DEFAULTS)
    const twice = withMinSdkVersion(once)
    expect(twice).toEqual(once)
    expect(twice.filter((p) => p.key === MIN_SDK_KEY)).toHaveLength(1)
  })
})

describe('it raises, and never lowers', () => {
  it('leaves a host that already targets higher alone', () => {
    // A host on 31 has a reason for it. Resetting it to 29 would widen that
    // host's support matrix without asking — discovered later in a crash report
    // from a device nobody meant to support.
    const host: Property[] = [{ type: 'property', key: MIN_SDK_KEY, value: '31' }]
    expect(withMinSdkVersion(host)).toBe(host)
    expect(readMinSdkVersion(withMinSdkVersion(host))).toBe(31)
  })

  it('raises a host that targets lower', () => {
    const host: Property[] = [{ type: 'property', key: MIN_SDK_KEY, value: '24' }]
    expect(readMinSdkVersion(withMinSdkVersion(host))).toBe(MIN_SDK_VERSION)
  })

  it('keeps an equal value as it is', () => {
    const host: Property[] = [{ type: 'property', key: MIN_SDK_KEY, value: '29' }]
    expect(withMinSdkVersion(host)).toBe(host)
  })

  it('replaces a value it cannot parse', () => {
    // Comparing against NaN is always false, so an unparseable value would
    // otherwise be left in place and the build would fail on it.
    const host: Property[] = [{ type: 'property', key: MIN_SDK_KEY, value: 'thirty' }]
    expect(readMinSdkVersion(withMinSdkVersion(host))).toBe(MIN_SDK_VERSION)
  })

  it('honours an explicit higher request from a host', () => {
    expect(readMinSdkVersion(withMinSdkVersion(DEFAULTS, 33))).toBe(33)
  })
})

describe('the plugin is wired up where a prebuild will find it', () => {
  const root = join(__dirname, '..', '..', '..')

  it('is declared as a published file', () => {
    const manifest = JSON.parse(
      readFileSync(join(root, 'packages/video-android/package.json'), 'utf8'),
    )
    // Absent from `files`, the plugin is not in the tarball and a consumer's
    // prebuild fails to resolve it — a failure that only appears after publish.
    expect(manifest.files).toContain('app.plugin.js')
    expect(manifest.files).toContain('plugin')
  })

  it('is listed by the example, which is what exercises it', () => {
    const app = JSON.parse(readFileSync(join(root, 'apps/example/app.json'), 'utf8'))
    expect(app.expo.plugins).toContain('@pictor-sdk/video-android')
  })

  /**
   * The plugin's code with its prose removed.
   *
   * Checked as code rather than as text: the doc comment says at length that
   * this plugin touches no permission, and a naive search for the word found
   * the explanation and failed.
   */
  const pluginCode = () =>
    readFileSync(join(root, 'packages/video-android/app.plugin.js'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '')

  it('adds nothing to the manifest', () => {
    // The adapter needs no permission: it opens whatever URI the host hands it.
    // A plugin that quietly added READ_MEDIA_VIDEO would give every consumer a
    // permission most of them do not want.
    const code = pluginCode()
    expect(code).not.toContain('withAndroidManifest')
    expect(code).not.toContain('AndroidConfig')
    expect(code).not.toMatch(/permission/i)
  })

  it('does not carry the example-only profiling marker', () => {
    // `<profileable android:shell="true"/>` lets any shell user profile the
    // process. Fine for a demo on a developer's desk; not a decision to make on
    // a consumer's behalf, so it lives in the example's own plugin.
    expect(pluginCode()).not.toContain('profileable')
  })
})
