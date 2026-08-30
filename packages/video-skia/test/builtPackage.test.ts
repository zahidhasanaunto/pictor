import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  decodeTextureMatrix,
  isUsableMatrix,
  mapCorner,
  mapCorners,
  textureTransformFor,
} from '../src/textureMatrix'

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
    for (const name of ['useExternalTexture']) {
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

/**
 * The orientation path, run the way a worklet actually runs it.
 *
 * A worklet is not called — it is *serialised*. The plugin takes the function's
 * body, carries across only the bindings it can capture, and rebuilds it in the
 * UI runtime. Anything the body reaches for that did not come with it is a bare
 * "Object is not a function" from inside `useDerivedValue`, on the device, with
 * no stack into our code.
 *
 * That is not hypothetical: the first build of the rotation fix crash-looped the
 * app exactly that way, because the derived value called `decodeTextureMatrix`
 * and `textureTransformFor` across a module boundary without the directive.
 *
 * So these tests do the same thing the plugin does. Each function is rebuilt
 * from its own source text with an **explicit** environment, which throws away
 * the real closure. If a function loses its directive, or starts reaching for
 * something the environment does not list, it fails here rather than on a phone.
 */
describe('the orientation path survives worklet serialisation', () => {
  /**
   * Rebuild a function from source with only what is handed to it.
   *
   * `toString()` gives the body without the closure, and `new Function` supplies
   * a fresh scope — so any free identifier that is not in `captured` is a
   * ReferenceError, which is the signal this test exists to produce.
   */
  function reconstitute<T extends (...args: never[]) => unknown>(
    fn: T,
    captured: Record<string, unknown>,
  ): T {
    const names = Object.keys(captured)
    const factory = new Function(...names, `"use strict"; return (${fn.toString()});`)
    return factory(...names.map((name) => captured[name])) as T
  }

  /**
   * The module constants a worklet plugin would capture: primitives, by value.
   *
   * Listed explicitly rather than imported. Adding a new module-scope binding to
   * the decode path means adding it here too, which is the moment to ask whether
   * it is something a worklet can carry — a number is, a Map or a class is not.
   */
  const INDICES = { A: 0, B: 1, C: 4, D: 5, E: 12, F: 13 }
  const QUARTER = Math.PI / 2

  const K = 0.99
  const build = (a: number, b: number, c: number, d: number, e: number, f: number) => {
    const m = new Array(16).fill(0)
    m[0] = a
    m[1] = b
    m[4] = c
    m[5] = d
    m[10] = 1
    m[12] = e
    m[13] = f
    m[15] = 1
    return m
  }
  const MATRICES = {
    rot0: build(1, 0, 0, -K, 0, K),
    rot90: build(0, K, 1, 0, 0, 0),
    rot180: build(-1, 0, 0, K, 1, 0),
    rot270: build(0, -K, -1, 0, 1, K),
  }

  it('keeps the worklet directive on every function the render path calls', () => {
    // Losing the directive is silent in every source test and fatal on device.
    for (const [name, fn] of Object.entries({
      mapCorner,
      mapCorners,
      isUsableMatrix,
      decodeTextureMatrix,
      textureTransformFor,
    })) {
      expect(fn.toString(), `${name} must be marked 'worklet'`).toMatch(
        /^[^{]*\{\s*(['"])worklet\1/,
      )
    }
  })

  it('runs the whole decode with nothing but its captured primitives', () => {
    // Rebuilt bottom-up, so each function is given the *reconstituted* helper
    // rather than the real one — a chain that only works if every link is
    // itself serialisable.
    const wMapCorner = reconstitute(mapCorner, INDICES)
    const wMapCorners = reconstitute(mapCorners, { mapCorner: wMapCorner })
    const wIsUsable = reconstitute(isUsableMatrix, INDICES)
    const wDecode = reconstitute(decodeTextureMatrix, {
      ...INDICES,
      isUsableMatrix: wIsUsable,
      mapCorners: wMapCorners,
    })
    const wTransform = reconstitute(textureTransformFor, { QUARTER })

    for (const [label, matrix] of Object.entries(MATRICES)) {
      const mapping = wDecode(matrix)
      expect(mapping, `${label} must decode inside a worklet`).not.toBeNull()
      // And it must agree with the real thing: a serialisable copy that
      // produced different numbers would be worse than one that threw.
      expect(mapping).toEqual(decodeTextureMatrix(matrix))
      expect(wTransform(mapping!, 400, 800)).toEqual(
        textureTransformFor(decodeTextureMatrix(matrix)!, 400, 800),
      )
    }
  })

  it('fails loudly when a binding is not carried across', () => {
    // The guard on the guard: if `reconstitute` silently inherited the module
    // scope, every assertion above would pass no matter what the code reached
    // for, and this suite would prove nothing.
    expect(() => reconstitute(mapCorner, {})(MATRICES.rot90, { u: 0, v: 0 })).toThrow(
      ReferenceError,
    )
  })

  it('ships the decode path in the built package, directive intact', () => {
    const built = readFileSync(join(dist, 'index.js'), 'utf8')
    for (const name of ['decodeTextureMatrix', 'textureTransformFor', 'mapCorner']) {
      expect(built, `${name} must reach consumers`).toContain(name)
    }
    // tsup must not treat the directive as a dead statement and drop it.
    expect(built.match(/["']worklet["']/g)?.length ?? 0).toBeGreaterThanOrEqual(5)
  })
})
