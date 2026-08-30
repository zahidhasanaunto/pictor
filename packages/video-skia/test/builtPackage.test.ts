import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Guards the package as consumers actually see it.
 *
 * The source tests all passed while the example screen died at runtime with
 * "undefined is not a function": a worklet-marked helper imported across a
 * package boundary is not linked at the call site. Testing `src` cannot catch
 * that, so these assertions look at the built output and at the boundary rule
 * itself.
 */
const dist = join(__dirname, '..', 'dist')
const root = join(__dirname, '..', '..', '..')

describe('the built package exposes what consumers import', () => {
  it('has been built', () => {
    expect(
      existsSync(join(dist, 'index.js')),
      'run `pnpm build` — these assertions describe the consumed package',
    ).toBe(true)
  })

  // The bundle cannot be imported here: it pulls in @shopify/react-native-skia,
  // which does not resolve outside a React Native runtime. These assertions are
  // therefore static — enough to catch a name that never reached the built
  // package, which is the failure they exist for.
  it('exports the hook that owns the worklet, not just the helpers', () => {
    const types = readFileSync(join(dist, 'index.d.ts'), 'utf8')
    // The hook is the supported entry point: its worklet is compiled inside
    // this package, so a consumer never calls one across the boundary.
    for (const name of ['useExternalTexture', 'useVideoFrame']) {
      expect(types, `${name} must be part of the built surface`).toContain(name)
    }
  })

  it('still exports the pure helpers, which are safe to call anywhere', () => {
    const types = readFileSync(join(dist, 'index.d.ts'), 'utf8')
    for (const name of ['externalTextureInfo', 'textureTransform', 'GL_NOT_PROTECTED']) {
      expect(types).toContain(name)
    }
    const built = readFileSync(join(dist, 'index.js'), 'utf8')
    for (const name of ['externalTextureInfo', 'textureTransform']) {
      expect(built, `${name} must be emitted, not just declared`).toContain(name)
    }
  })

  it('declares glProtected as a number in the built types', () => {
    // A boolean here is the mistake that throws inside JsiTextureInfo before
    // Skia sees the texture, so the shape is pinned where consumers read it.
    const types = readFileSync(join(dist, 'index.d.ts'), 'utf8')
    expect(types).toMatch(/glProtected:\s*number/)
  })

  it('keeps the worklet directive in the built helpers', async () => {
    // tsup must not strip it: a consumer resolving this package from source
    // relies on the directive surviving into whatever it reads.
    const source = readFileSync(join(dist, 'index.js'), 'utf8')
    expect(source).toContain('worklet')
  })
})

describe('the example does not reimplement what the package owns', () => {
  const screens = join(root, 'apps', 'example', 'src', 'screens')

  it('never copies the span-not-sign transform arithmetic', () => {
    // The rule cost a device run to establish. A second copy is a second
    // implementation that will drift, so consumers go through the hook.
    for (const file of ['Media3Lab.tsx']) {
      const path = join(screens, file)
      if (!existsSync(path)) continue
      const text = readFileSync(path, 'utf8')
      expect(text, `${file} should use useExternalTexture`).not.toMatch(
        /Math\.abs\(\s*sy\b/,
      )
      expect(text).not.toMatch(/glProtected:\s*\d/)
    }
  })
})
