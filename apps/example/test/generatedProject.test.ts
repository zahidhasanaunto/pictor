import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { MIN_SDK_VERSION } from '../../../packages/video-android/plugin/gradleProperties.js'

/**
 * What a prebuild actually produced, when there is one to look at.
 *
 * The plugin tests prove the *rules*; this proves the **result**. They are not
 * the same thing: a plugin that is correct but not listed, or listed under a
 * specifier the resolver cannot find, passes every unit test and generates a
 * project without the setting. That happened — the plugin required
 * `expo/config-plugins`, which does not resolve from inside a pnpm workspace
 * package, and the build failed in `expo-constants` rather than anywhere that
 * mentioned this package.
 *
 * `android/` is generated and git-ignored, so these skip on a fresh clone rather
 * than failing. They are a gate for a machine that has prebuilt, not a
 * requirement to prebuild.
 */

const ANDROID = join(__dirname, '..', 'android')
const generated = existsSync(ANDROID)
const describeGenerated = generated ? describe : describe.skip

describeGenerated('the generated Android project carries what the config asked for', () => {
  const read = (path: string) => readFileSync(join(ANDROID, path), 'utf8')

  it('has the adapter minimum SDK', () => {
    // From `@pictor-sdk/video-android`'s config plugin. Was a hand edit, which a
    // clean prebuild silently removed.
    const properties = read('gradle.properties')
    const match = properties.match(/^android\.minSdkVersion=(\d+)$/m)
    expect(match).not.toBeNull()
    expect(Number(match![1])).toBeGreaterThanOrEqual(MIN_SDK_VERSION)
  })

  it('has the example-only profiling marker', () => {
    expect(read('app/src/main/AndroidManifest.xml')).toContain(
      '<profileable android:shell="true"/>',
    )
  })

  it('removes every broad media permission rather than merely omitting it', () => {
    // Omission is not enough: library manifests merge their own copies back in,
    // which is how READ_EXTERNAL_STORAGE returned after being deleted by hand.
    const manifest = read('app/src/main/AndroidManifest.xml')
    for (const permission of [
      'READ_MEDIA_IMAGES',
      'READ_MEDIA_VIDEO',
      'READ_EXTERNAL_STORAGE',
      'WRITE_EXTERNAL_STORAGE',
      'CAMERA',
    ]) {
      expect(manifest).toContain(
        `<uses-permission android:name="android.permission.${permission}" tools:node="remove"/>`,
      )
    }
  })

  it('grants none of them in the merged manifest, when one has been built', () => {
    const merged = join(
      ANDROID,
      'app/build/intermediates/merged_manifest/release/processReleaseManifest/AndroidManifest.xml',
    )
    if (!existsSync(merged)) return
    const manifest = readFileSync(merged, 'utf8')
    for (const permission of ['READ_MEDIA_IMAGES', 'READ_MEDIA_VIDEO']) {
      expect(manifest).not.toContain(`android.permission.${permission}`)
    }
  })
})
