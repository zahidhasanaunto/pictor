import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { applyProfileable, hasProfileable } from '../plugins/withProfileable/applyProfileable.js'

/**
 * The profiling marker is example-only, and a clean prebuild must still produce it.
 *
 * It used to be a hand edit to a generated, git-ignored manifest. That works
 * until the next `expo prebuild --clean`, and then a release-build profiling
 * session comes back with no process to attach to — which reads as a broken
 * tracing setup rather than a missing manifest line.
 */

const manifest = () => ({
  manifest: {
    application: [{ $: { 'android:name': '.MainApplication' }, activity: [] }],
  },
})

describe('the profiling marker survives a clean prebuild', () => {
  it('is added to a freshly generated manifest', () => {
    const tree = manifest()
    expect(hasProfileable(tree)).toBe(false)
    expect(hasProfileable(applyProfileable(tree))).toBe(true)
  })

  it('is idempotent — aapt2 rejects a duplicate element', () => {
    const tree = applyProfileable(applyProfileable(manifest()))
    expect(tree.manifest.application[0].profileable).toHaveLength(1)
  })

  it('leaves the rest of the application alone', () => {
    const tree = applyProfileable(manifest())
    expect(tree.manifest.application[0].$['android:name']).toBe('.MainApplication')
  })

  it('does nothing to a tree with no application, rather than throwing', () => {
    expect(() => applyProfileable({ manifest: {} })).not.toThrow()
    expect(hasProfileable({ manifest: {} })).toBe(false)
  })
})

describe('it stays on the example side of the boundary', () => {
  const root = join(__dirname, '..', '..', '..')

  it('is listed by the example', () => {
    const app = JSON.parse(readFileSync(join(root, 'apps/example/app.json'), 'utf8'))
    expect(app.expo.plugins).toContain('./plugins/withProfileable')
  })

  it('appears nowhere under packages/', () => {
    // Installing an adapter must not make a consumer's release build
    // shell-profileable. Enforced here rather than remembered.
    const adapter = readFileSync(join(root, 'packages/video-android/app.plugin.js'), 'utf8')
    expect(adapter).not.toContain('profileable')
  })
})

describe('the example asks for no media permission', () => {
  it('blocks every broad media grant in app.json, not in a generated manifest', () => {
    // `expo-image-picker` uses Android's system photo picker, which needs none
    // of these. Blocking them in config rather than editing the merged manifest
    // is what makes it survive a regeneration — and library manifest merges put
    // them back if only the app manifest is edited.
    const app = JSON.parse(readFileSync(join(__dirname, '..', 'app.json'), 'utf8'))
    expect(app.expo.android.blockedPermissions).toEqual(
      expect.arrayContaining([
        'android.permission.READ_MEDIA_IMAGES',
        'android.permission.READ_MEDIA_VIDEO',
        'android.permission.READ_EXTERNAL_STORAGE',
        'android.permission.WRITE_EXTERNAL_STORAGE',
      ]),
    )
  })
})
