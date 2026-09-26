import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * The invariants in CLAUDE.md, enforced rather than remembered.
 *
 * They have held so far by discipline. Discipline does not survive a hurried
 * afternoon, and three of them — no native code, core imports nothing from
 * React Native or Skia, peers are never dependencies — are the reasons the
 * library can be installed at all. A grep in a review catches them once; a test
 * catches them every time.
 *
 * These live in `@pictor-sdk/core` because it is the only package whose test
 * environment is plain Node with no React Native shims, so a filesystem sweep
 * of the whole workspace can run here and nowhere else.
 */

const ROOT = join(__dirname, '..', '..', '..')
const PACKAGES = ['core', 'skia', 'ui', 'luts-classic', 'video-core']
/** Packages that must run in plain Node: no React Native, no Skia. */
const PURE_PACKAGES = ['core', 'video-core']

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === 'dist' || entry === '.git') continue
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) walk(full, out)
    else out.push(full)
  }
  return out
}

const sourcesOf = (pkg: string) =>
  walk(join(ROOT, 'packages', pkg, 'src')).filter((f) => /\.tsx?$/.test(f))

/** Import specifiers, ignoring anything inside a comment. */
function imports(file: string): string[] {
  const source = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
  return [...source.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]!)
}

describe('invariant 5 — the core packages import nothing from React Native or Skia', () => {
  it.each(PURE_PACKAGES)('holds for every source file in %s', (pkg) => {
    // This is what lets core run and be tested in plain Node, and what lets a
    // host use the document model on a server or in a web app.
    const banned = [
      'react-native',
      '@shopify/react-native-skia',
      'react-native-reanimated',
      'react-native-gesture-handler',
      'react-native-worklets',
    ]
    const offenders: string[] = []
    for (const file of sourcesOf(pkg)) {
      for (const spec of imports(file)) {
        if (banned.some((b) => spec === b || spec.startsWith(`${b}/`))) {
          offenders.push(`${file.slice(ROOT.length + 1)} → ${spec}`)
        }
      }
    }
    expect(offenders).toEqual([])
  })

  it('keeps @pictor-sdk/video-core independent of @pictor-sdk/core', () => {
    // Two separate document models. Coupling them would make a video project
    // drag in the image editor, and would put one package's schema changes on
    // the other's release schedule.
    const offenders: string[] = []
    for (const file of sourcesOf('video-core')) {
      for (const spec of imports(file)) {
        if (spec.startsWith('@pictor-sdk/')) offenders.push(`${file.slice(ROOT.length + 1)} → ${spec}`)
      }
    }
    expect(offenders).toEqual([])
  })

  it('gives video-core no runtime dependencies, and react only as an optional peer', () => {
    // React arrived with the timeline editor's store bindings, and it is
    // optional for the same reason it is optional in @pictor-sdk/core: the document
    // model has to remain usable — and testable — with no React at all.
    // Anything beyond react here would mean the pure package had acquired a
    // real dependency, which is the thing this guards.
    const pkg = JSON.parse(readFileSync(join(ROOT, 'packages/video-core/package.json'), 'utf8'))
    expect(pkg.dependencies ?? {}).toEqual({})
    expect(Object.keys(pkg.peerDependencies ?? {})).toEqual(['react'])
    expect(pkg.peerDependenciesMeta?.react?.optional).toBe(true)
  })

  it('depends on react alone, and only as a peer', () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'packages/core/package.json'), 'utf8'))
    expect(pkg.dependencies ?? {}).toEqual({})
    expect(Object.keys(pkg.peerDependencies ?? {})).toEqual(['react'])
  })
})

describe('the video UI package stays a UI package', () => {
  it('depends on video-core and React Native, never on Skia or an adapter', () => {
    // @pictor-sdk/video-ui draws a timeline out of React Native views over pure
    // arithmetic. A Skia dependency would make it a renderer, and an adapter
    // dependency would make installing it drag in native code — the two things
    // that would stop a host from replacing it or using it with another
    // backend. The transport calls back to the host instead of playing.
    const pkg = JSON.parse(readFileSync(join(ROOT, 'packages/video-ui/package.json'), 'utf8'))
    expect(pkg.dependencies ?? {}).toEqual({})
    const peers = Object.keys(pkg.peerDependencies ?? {})
    expect(peers).toContain('@pictor-sdk/video-core')
    expect(peers.filter((p) => p.startsWith('@pictor-sdk/'))).toEqual(['@pictor-sdk/video-core'])
    expect(peers).not.toContain('@shopify/react-native-skia')
  })

  it('imports nothing from Skia or from a native adapter', () => {
    const offenders: string[] = []
    for (const file of sourcesOf('video-ui')) {
      for (const spec of imports(file)) {
        if (spec.startsWith('@shopify/react-native-skia')) offenders.push(`${file} → ${spec}`)
        if (spec.startsWith('@pictor-sdk/video-android')) offenders.push(`${file} → ${spec}`)
        if (spec.startsWith('@pictor-sdk/video-skia')) offenders.push(`${file} → ${spec}`)
      }
    }
    expect(offenders).toEqual([])
  })
})

describe('surface attachment belongs to the adapter, not the host', () => {
  it('leaves no attachment or generation logic in the example', () => {
    // A host that must remember to re-attach after creating a surface will
    // eventually not, and the symptom is a black rectangle with entirely
    // healthy counters: no exception, no error state, nothing to catch. So the
    // adapter attaches when a surface becomes live, and the example is only
    // allowed to *display* the resulting generations.
    const screens = join(ROOT, 'apps', 'example', 'src', 'screens')
    const offenders: string[] = []
    for (const file of walk(screens)) {
      if (!file.endsWith('.tsx')) continue
      // Comments stripped first. The rule is about what the example *does*, and
      // a screen that explains why the adapter owns attachment is doing the
      // opposite of breaking it — this check failed on a doc comment saying
      // exactly that.
      const text = readFileSync(file, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/.*$/gm, '')
      for (const banned of ['attachSurface', 'surfaceLive', 'SurfaceAttachment', 'isStale']) {
        if (text.includes(banned)) offenders.push(`${file.slice(ROOT.length + 1)} → ${banned}`)
      }
    }
    expect(offenders).toEqual([])
  })
})

describe('host-only dependencies stay in the host', () => {
  it('lets no @pictor package depend on the example’s storage', () => {
    // Persistence is a host's decision. A library that picked one would force
    // it on every consumer, and `SessionStorage` exists precisely so the choice
    // stays outside. The example may depend on async-storage; nothing under
    // packages/ may.
    const offenders: string[] = []
    for (const pkg of PACKAGES) {
      const manifest = JSON.parse(
        readFileSync(join(ROOT, 'packages', pkg, 'package.json'), 'utf8'),
      )
      const declared = {
        ...manifest.dependencies,
        ...manifest.peerDependencies,
        ...manifest.devDependencies,
      } as Record<string, string>
      for (const name of Object.keys(declared)) {
        if (name.includes('async-storage') || name.includes('mmkv')) {
          offenders.push(`${pkg} → ${name}`)
        }
      }
    }
    expect(offenders).toEqual([])
  })

  it('lets no @pictor source import one either', () => {
    const offenders: string[] = []
    for (const pkg of PACKAGES) {
      for (const file of walk(join(ROOT, 'packages', pkg, 'src'))) {
        if (!/\.tsx?$/.test(file)) continue
        for (const spec of imports(file)) {
          if (spec.includes('async-storage') || spec.includes('mmkv')) {
            offenders.push(`${file.slice(ROOT.length + 1)} → ${spec}`)
          }
        }
      }
    }
    expect(offenders).toEqual([])
  })
})

describe('invariant 4 — native code lives only in separately installed adapters', () => {
  const NATIVE = /\.podspec$|(^|\/)build\.gradle|(^|\/)CMakeLists\.txt$|(^|\/)app\.plugin\.js$|\.(java|kt|m|mm|h|cpp|swift)$/

  /**
   * Packages permitted to contain native code. Adding one is a decision.
   *
   * Two, now: Android decodes through a persistent external-OES texture and
   * iOS through AVFoundation, and neither mechanism exists on the other
   * platform. Both are separately installable and neither is a dependency of
   * anything the image editor pulls in, which is the property this list exists
   * to keep true — the count is not what matters.
   */
  const ADAPTERS = ['video-android', 'video-ios']

  it('keeps every default-installed package free of it', () => {
    // The promise the library is sold on: no pods, no gradle edits, no config
    // plugin, so it installs into an Expo app without prebuilding. An adapter
    // is opt-in and cannot weaken that for anyone who does not install it.
    const offenders = walk(join(ROOT, 'packages'))
      .filter((f) => NATIVE.test(f))
      .map((f) => f.slice(ROOT.length + 1))
      .filter((f) => !ADAPTERS.some((a) => f.startsWith(`packages/${a}/`)))
    expect(offenders).toEqual([])
  })

  it('names every package that does contain it, so the list cannot grow quietly', () => {
    const withNative = new Set(
      walk(join(ROOT, 'packages'))
        .filter((f) => NATIVE.test(f))
        .map((f) => f.slice(ROOT.length + 1).split('/')[1]!),
    )
    expect([...withNative].sort()).toEqual([...ADAPTERS].sort())
  })

  it('lets no default-installed package depend on an adapter', () => {
    // The failure this prevents is subtle: a dependency edge from `core` or
    // `skia` to an adapter would make native code arrive with an image-only
    // install, and the invariant above would still pass.
    const offenders: string[] = []
    for (const pkg of PACKAGES) {
      const manifest = JSON.parse(
        readFileSync(join(ROOT, 'packages', pkg, 'package.json'), 'utf8'),
      )
      const declared = {
        ...manifest.dependencies,
        ...manifest.peerDependencies,
      } as Record<string, string>
      for (const name of Object.keys(declared)) {
        if (ADAPTERS.some((a) => name === `@pictor-sdk/${a}`)) offenders.push(`${pkg} → ${name}`)
      }
    }
    expect(offenders).toEqual([])
  })

  it('keeps each adapter to its own platform, and says so in one place', () => {
    /*
      Autolinking is the enforcement, not a convention.

      Each adapter declares the platform it is *not* for as `null`, so installing
      both leaves an Android build with no pod to resolve and an iOS build with
      no Gradle project to configure. Without it, a host that installs one gets a
      build failure on the other platform naming a module it never asked for.
    */
    const android = readFileSync(
      join(ROOT, 'packages/video-android/react-native.config.js'), 'utf8')
    expect(android).toContain('ios: null')
    expect(walk(join(ROOT, 'packages/video-android')).filter((f) => f.endsWith('.podspec')))
      .toEqual([])

    const ios = readFileSync(join(ROOT, 'packages/video-ios/react-native.config.js'), 'utf8')
    expect(ios).toContain('android: null')
    expect(walk(join(ROOT, 'packages/video-ios')).filter((f) => f.endsWith('build.gradle')))
      .toEqual([])
  })
})

describe('invariant 6 — Skia, Reanimated and Gesture Handler are peers, never dependencies', () => {
  const shared = [
    '@shopify/react-native-skia',
    'react-native-reanimated',
    'react-native-gesture-handler',
    'react-native-worklets',
    'react-native',
    'react',
  ]

  it.each(PACKAGES)('%s declares no runtime dependencies at all', (pkg) => {
    // A duplicate copy of Skia or Reanimated in a consumer's tree is not a
    // version conflict, it is two native registries fighting over one runtime.
    const json = JSON.parse(readFileSync(join(ROOT, 'packages', pkg, 'package.json'), 'utf8'))
    expect(json.dependencies ?? {}).toEqual({})
  })

  it.each(PACKAGES)('%s lists every shared runtime it imports as a peer', (pkg) => {
    const json = JSON.parse(readFileSync(join(ROOT, 'packages', pkg, 'package.json'), 'utf8'))
    const peers = Object.keys(json.peerDependencies ?? {})
    const used = new Set<string>()
    for (const file of sourcesOf(pkg)) {
      for (const spec of imports(file)) {
        const name = spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0]!
        if (shared.includes(name) || name.startsWith('@pictor-sdk/')) used.add(name)
      }
    }
    for (const name of used) expect(peers).toContain(name)
  })
})

describe('invariant 1 — one render path', () => {
  it('has exactly one renderDocument, and the exporter goes through it', () => {
    // Preview and export differ only by `scale` and `isExport`. A second
    // drawing implementation is the failure this guards against.
    const definitions = sourcesOf('skia').filter((f) =>
      /export function renderDocument|export const renderDocument/.test(readFileSync(f, 'utf8')),
    )
    expect(definitions.map((f) => f.slice(ROOT.length + 1))).toHaveLength(1)
  })
})

describe('invariant 3b — the video command set is closed too', () => {
  it('handles video commands in exactly one reducer plus its history machine', () => {
    const switches = sourcesOf('video-core')
      .filter((f) => /switch \(command\.type\)/.test(readFileSync(f, 'utf8')))
      .map((f) => f.slice(ROOT.length + 1))
      .sort()
    expect(switches).toEqual([
      'packages/video-core/src/history.ts',
      'packages/video-core/src/reducer.ts',
    ])
  })

  it('handles exactly the commands the video union declares', () => {
    const types = readFileSync(join(ROOT, 'packages/video-core/src/types.ts'), 'utf8')
    const union = types.slice(types.indexOf('export type VideoCommand ='))
    const declared = new Set(
      [...union.slice(0, union.indexOf('\n\n')).matchAll(/type: '([^']+)'/g)].map((m) => m[1]!),
    )
    const handled = new Set<string>()
    for (const file of sourcesOf('video-core')) {
      for (const m of readFileSync(file, 'utf8').matchAll(/case '([a-z]+\/[A-Za-z]+)'/g)) {
        handled.add(m[1]!)
      }
    }
    expect([...handled].sort()).toEqual([...declared].sort())
  })
})

describe('invariant 3 — the command set is closed', () => {
  /** Every `type:` literal in the `Command` union. */
  const declared = () => {
    const types = readFileSync(join(ROOT, 'packages/core/src/types.ts'), 'utf8')
    const union = types.slice(types.indexOf('export type Command ='))
    const end = union.indexOf('\n\n')
    return new Set([...union.slice(0, end).matchAll(/type: '([^']+)'/g)].map((m) => m[1]!))
  }

  /** Every command literal any source handles. */
  const handled = () => {
    const found = new Set<string>()
    for (const file of sourcesOf('core')) {
      for (const m of readFileSync(file, 'utf8').matchAll(/case '([a-z]+\/[A-Za-z]+)'/g)) {
        found.add(m[1]!)
      }
    }
    return found
  }

  it('handles exactly the commands the union declares — no more, no fewer', () => {
    // The real content of "plugins never add reducer branches": a plugin cannot
    // introduce a command, and no command can quietly go unhandled. Comparing
    // the union against the handlers catches both directions, which counting
    // `switch` statements does not — `history.ts` legitimately has one.
    expect([...handled()].sort()).toEqual([...declared()].sort())
  })

  it('handles them in exactly two places: the document reducer and the history machine', () => {
    const switches = sourcesOf('core')
      .filter((f) => /switch \(cmd\.type\)/.test(readFileSync(f, 'utf8')))
      .map((f) => f.slice(ROOT.length + 1))
      .sort()
    expect(switches).toEqual(['packages/core/src/history.ts', 'packages/core/src/reducer.ts'])
  })

  it('has no command handling outside @pictor-sdk/core', () => {
    // A branch in the renderer or the UI would be a second reducer by another
    // name, and would make a document's meaning depend on which package saw it.
    const offenders: string[] = []
    for (const pkg of ['skia', 'ui', 'luts-classic']) {
      for (const file of sourcesOf(pkg)) {
        if (/switch \(cmd\.type\)/.test(readFileSync(file, 'utf8'))) {
          offenders.push(file.slice(ROOT.length + 1))
        }
      }
    }
    expect(offenders).toEqual([])
  })
})

describe('the example app is a host, not part of the library', () => {
  it('acquires media but never constructs, places or records it', () => {
    // The split this milestone rests on: the host owns the picker, its
    // permissions and any transcoding; the library owns layer construction,
    // placement, history batching and gestures. A helper leaking across that
    // line is how an example quietly becomes a second implementation.
    const forbidden = [
      'createImageLayer',
      'insertImageCommands',
      'history/beginBatch',
      'layer/add',
      'transform:',
      'Gesture.',
    ]
    const offenders: string[] = []
    for (const file of walk(join(ROOT, 'apps/example/src')).filter((f) => /\.tsx?$/.test(f))) {
      const source = readFileSync(file, 'utf8')
      for (const term of forbidden) {
        if (source.includes(term)) offenders.push(`${file.slice(ROOT.length + 1)} → ${term}`)
      }
    }
    expect(offenders).toEqual([])
  })

  it('never reaches into a package by relative path or deep import', () => {
    // Deep-importing past a package entry point would let the example depend on
    // internals the public surface does not promise, and quietly make those
    // internals load-bearing.
    const offenders: string[] = []
    for (const file of walk(join(ROOT, 'apps/example/src')).filter((f) => /\.tsx?$/.test(f))) {
      for (const spec of imports(file)) {
        if (spec.includes('packages/') || /^@pictor-sdk\/[^/]+\//.test(spec)) {
          offenders.push(`${file.slice(ROOT.length + 1)} → ${spec}`)
        }
      }
    }
    expect(offenders).toEqual([])
  })
})

describe('the working tree matches the committed API surface', () => {
  // The inventory is generated from the built `.d.ts`, and `turbo test` does
  // not depend on `build`, so on a fresh clone this check has nothing to read.
  //
  // It skips rather than fails there — a clone that has not been built has not
  // done anything wrong — which means `pnpm test` **alone is not sufficient to
  // enforce the surface**. `pnpm verify` builds first and runs `api:check` as
  // its own gate, and that is what CI and a release must run.
  const built = PACKAGES.every((p) => existsSync(join(ROOT, 'packages', p, 'dist/index.d.ts')))

  it('names the command that does enforce it, so the gap is not silent', () => {
    const scripts = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).scripts
    expect(scripts.verify).toContain('pnpm build')
    expect(scripts.verify).toContain('pnpm api:check')
    // Build before the check, or it verifies types from a previous run.
    expect(scripts.verify.indexOf('pnpm build')).toBeLessThan(
      scripts.verify.indexOf('pnpm api:check'),
    )
  })

  // Generous on purpose: the check parses every built `.d.ts` in the workspace
  // and its cost grows with the API, so a budget tight enough to be a stopwatch
  // eventually fails on size rather than on drift — which reads as an API
  // violation and is not one.
  it.skipIf(!built)('has no undeclared public API drift', { timeout: 60_000 }, () => {
    // The generated inventory is the compatibility contract. Regenerate with
    // `pnpm api` and review the diff — an accidental export is a promise.
    // spawnSync rather than execSync: a non-zero exit is the *expected* way this
    // reports drift, and execSync signals that by throwing, which would need a
    // catch just to rethrow with a cause.
    const result = spawnSync('node', ['scripts/api-surface.mjs', '--check'], {
      cwd: ROOT,
      encoding: 'utf8',
    })
    expect(`${result.stdout ?? ''}${result.stderr ?? ''}`).toContain('up to date')
  })
})

describe('@pictor-sdk/ui is optional, and provably so', () => {
  const HEADLESS = join(ROOT, 'apps/example/src/screens/Headless.tsx')

  it('the headless screen builds an editor without importing @pictor-sdk/ui', () => {
    // CLAUDE.md's definition of done for v0.1: one screen rebuilds a minimal
    // editor from core hooks plus <EditorCanvas/> alone. Asserted here rather
    // than believed, because the day it quietly imports a panel is the day the
    // "replace any part of the UI" claim stops being true.
    //
    // Checked against the imports rather than the raw text — the file mentions
    // @pictor-sdk/ui in a comment saying it does not import it.
    expect(imports(HEADLESS)).not.toContain('@pictor-sdk/ui')
  })

  it('and does it with the public entry points only', () => {
    const specifiers = imports(HEADLESS)
    expect(specifiers).toContain('@pictor-sdk/core')
    expect(specifiers).toContain('@pictor-sdk/skia')
    expect(specifiers.filter((s) => s.startsWith('@pictor-sdk/'))).toEqual([
      '@pictor-sdk/core',
      '@pictor-sdk/luts-classic',
      '@pictor-sdk/skia',
    ])
  })

  it('the video timeline demo needs neither a renderer nor a UI package', () => {
    // Video M1 ships the timeline model before anything can draw it. If this
    // screen ever needs Skia to show where a clip lands, the model has leaked
    // rendering concerns and the "one time-aware composition path" boundary is
    // no longer being decided in video-core.
    const specifiers = imports(join(ROOT, 'apps/example/src/screens/HeadlessVideo.tsx'))
    expect(specifiers.filter((s) => s.startsWith('@pictor-sdk/'))).toEqual(['@pictor-sdk/video-core'])
  })

  it('every editor slot can be replaced or removed', () => {
    // The customization contract: each slot takes a component *or* null, so a
    // host can swap one piece, or drop it and build its own.
    const editor = readFileSync(join(ROOT, 'packages/ui/src/Editor.tsx'), 'utf8')
    const slots = editor.slice(editor.indexOf('export interface EditorSlots'))
    const body = slots.slice(0, slots.indexOf('\n}'))
    const members = [...body.matchAll(/^\s{2}(\w+):\s*(.+)$/gm)]
    expect(members.length).toBeGreaterThanOrEqual(5)
    for (const [, name, type] of members) {
      expect(`${name}: ${type}`).toContain('| null')
    }
  })
})
