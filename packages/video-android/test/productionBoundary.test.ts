import { readFileSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// CommonJS, deliberately: `plugin/gradleProperties.js` runs inside a prebuild,
// where an ESM import is not what Expo's config plugins load.
const { MIN_SDK_VERSION } = createRequire(import.meta.url)('../plugin/gradleProperties')

/**
 * The gate architecture cannot be reached from a shipped build.
 *
 * Not "the production exporter does not call it" — that is a statement about one
 * file, and the requirement is about the binary. These read the sources, because
 * the properties they check are structural: a guard that a later edit removes
 * would otherwise be discovered by a user whose export was injected with a
 * failure.
 *
 * Three separate claims, and all three are needed:
 *
 * 1. Production TypeScript contains no gate call.
 * 2. Whether the controls exist is a **compile-time** constant, not a mutable
 *    runtime flag that a call can set.
 * 3. Every site that would act on an injected fault reads that constant, so a
 *    value which somehow got set still could not do anything.
 */

const SRC = join(__dirname, '..', 'src')
const NATIVE = join(
  __dirname,
  '..',
  'android',
  'src',
  'main',
  'java',
  'dev',
  'pictor',
  'video',
)

const read = (dir: string, file: string) => readFileSync(join(dir, file), 'utf8')

/** Every adapter source except the TurboModule declaration. */
const productionSources = readdirSync(SRC)
  .filter((f) => f.endsWith('.ts') || f.endsWith('.tsx'))
  .filter((f) => f !== 'NativePictorVideo.ts')
  .map((f) => ({ file: f, text: read(SRC, f) }))

describe('production TypeScript reaches no gate', () => {
  it('has sources to check, so an empty glob cannot pass this suite', () => {
    // A directory read that silently returned nothing would make every
    // assertion below vacuous.
    expect(productionSources.length).toBeGreaterThan(5)
    expect(productionSources.map((s) => s.file)).toContain('exporter.ts')
  })

  it.each(productionSources.map((s) => s.file))('%s calls no exportGate method', (file) => {
    const text = productionSources.find((s) => s.file === file)!.text
    const calls = [...text.matchAll(/\.exportGate\w+/g)].map((m) => m[0])
    expect(calls).toEqual([])
  })

  it('declares the gate surface only in the TurboModule spec', () => {
    // The spec has to name them — codegen needs the shapes — but naming a
    // method is not calling one.
    const spec = read(SRC, 'NativePictorVideo.ts')
    expect(spec).toMatch(/exportGate/)
    expect(spec).not.toMatch(/\.exportGate\w+\(/)
  })

  it('has no production native method routing through a gate one', () => {
    /*
      The claim that mattered, and the one the TypeScript check does not make.

      `exportRunProjectAsync` used to call `exportGateRunProject`, so guarding
      the gate surface killed every real export in a release build — the
      TypeScript was clean and the native entry point was not. Found on device,
      pinned here.
    */
    const module = read(NATIVE, 'PictorVideoModule.kt')
    const offenders: string[] = []
    let current = ''
    for (const line of module.split('\n')) {
      const declaration = /(?:override |private )fun (\w+)\(/.exec(line)
      if (declaration) current = declaration[1]!
      if (current.startsWith('exportGate') || line.includes('override fun')) continue
      if (/\bexportGate\w+\(/.test(line)) offenders.push(`${current}: ${line.trim()}`)
    }
    expect(offenders).toEqual([])
  })

  it('uses the scoped release rather than the sweep', () => {
    const exporter = read(SRC, 'exporter.ts')
    // The sweep takes temporaries a caller may still own.
    expect(exporter).not.toMatch(/exportGateReleaseTemporary/)
    expect(exporter).toMatch(/exportReleaseTemporaryOutput/)
  })
})

/*
  The library's floor and the floor a prebuild writes are one number.

  They live in two files — `android/build.gradle` and `plugin/gradleProperties.js`
  — and the failure when they disagree is remote from either: a prebuild writes
  `android.minSdkVersion`, the manifest merger then rejects the library for being
  higher, and the message names neither file. This is cheaper than reading that
  error.
*/
/*
  Autolinking must not start the adapter.

  A host can install this package and still choose not to enable it — on an API
  level it has not verified, say. That choice is only real if merely *linking*
  the adapter does nothing: autolinking instantiates the package class on every
  Android device at startup, whatever JS does or does not import.

  Three properties make it nothing, and each is one edit away from being false:
  the module is not eagerly initialised, its class holds the `System.loadLibrary`
  that pulls in the native library, and the constructor does no work. So a device
  that never touches the module from JS never loads the class, never loads the
  `.so`, and never reaches a line of this adapter.
*/
/*
  Names the native code resolves as strings survive a consumer's R8.

  `FindClass("dev/pictor/video/VideoSurface")` is a reference R8 cannot see, so
  in a host that minifies it renames the class and the lookup returns null. It
  happened: `VideoSurface` became `oc.P0`, the string was in none of the APK's
  dex files, and the first native call aborted the process with
  `JNI DETECTED ERROR IN APPLICATION: java_class == null` — blamed on an
  unrelated thread.

  Two things have to hold, and each is one edit from being false: the rules must
  cover every class native names, and Gradle must ship them to the consumer.
*/
describe('the names native resolves are kept for consumers', () => {
  const cpp = readFileSync(
    join(__dirname, '..', 'android', 'src', 'main', 'cpp', 'pictor_videosurface.cpp'),
    'utf8',
  )
  const rules = readFileSync(
    join(__dirname, '..', 'android', 'consumer-rules.pro'),
    'utf8',
  )
  const gradle = readFileSync(join(__dirname, '..', 'android', 'build.gradle'), 'utf8')

  it('ships the rules to consumers', () => {
    expect(gradle).toMatch(/consumerProguardFiles "consumer-rules\.pro"/)
  })

  it('keeps every class the C++ looks up by name', () => {
    const looked = [...cpp.matchAll(/pictorFindClass\(e, "([^"]+)"\)/g)]
      // The group is only absent if the pattern above stops having one, which
      // would make every assertion below vacuous rather than failing.
      .flatMap((m) => (m[1] === undefined ? [] : [m[1].replace(/\//g, '.')]))
    expect(looked.length).toBeGreaterThan(0)
    for (const name of looked) {
      expect(rules).toContain(`-keep class ${name} {`)
    }
  })

  it('goes through the guarded helpers, never a raw lookup', () => {
    // A raw `FindClass` on this package's own classes is the shape that aborts.
    const raw = [...cpp.matchAll(/e->FindClass\("(dev\/pictor[^"]*)"\)/g)]
    expect(raw.map((m) => m[1])).toEqual([])
  })

  it('keeps nothing belonging to the host', () => {
    // An adapter that widened a consumer's keep rules would trade the host's
    // app size for its own convenience.
    expect(rules).not.toMatch(/-keep class (com\.facebook|com\.swmansion|androidx|com\.google)/)
    expect(rules).not.toMatch(/-keep class \*\*? \{/)
    expect(rules).not.toMatch(/-dontobfuscate|-dontshrink|-dontoptimize/)
  })
})

describe('linking the adapter does not start it', () => {
  const pkg = read(NATIVE, 'PictorVideoPackage.kt')
  const module = read(NATIVE, 'PictorVideoModule.kt')

  it('does not ask React Native for eager initialisation', () => {
    // The `false` here is the one that matters; it is positional in
    // ReactModuleInfo, which is exactly why it deserves a test naming it.
    expect(pkg).toMatch(/false, \/\/ needsEagerInit/)
    expect(pkg).not.toMatch(/true, \/\/ needsEagerInit/)
  })

  it('constructs the module only when it is asked for by name', () => {
    expect(pkg).toMatch(/if \(name == PictorVideoModule\.NAME\) PictorVideoModule\(reactContext\)/)
  })

  it('loads the native library from the module, not the package', () => {
    // In the module's companion: class-load time, and the class does not load
    // until `getModule` above constructs it.
    expect(module).toMatch(/init \{ System\.loadLibrary\("pictor_video"\) \}/)
    expect(pkg).not.toMatch(/System\.loadLibrary/)
  })

  it('does nothing in the constructor', () => {
    /*
      `class PictorVideoModule(ctx) : NativePictorVideoSpec(ctx) {` followed by
      declarations only — no `init { … }` block. An init block here would run on
      first construction, which is the moment this whole arrangement exists to
      keep cheap.
    */
    const body = module.slice(module.indexOf('class PictorVideoModule'))
    const initBlock = body.match(/^\s{4}init\s*\{/m)
    expect(initBlock).toBeNull()
  })
})

describe('the build floor is declared once, in two places', () => {
  const gradle = readFileSync(join(__dirname, '..', 'android', 'build.gradle'), 'utf8')

  it('agrees between Gradle and the config plugin', () => {
    const declared = gradle.match(/^\s*minSdk (\d+)/m)?.[1]
    expect(declared).toBeDefined()
    expect(Number(declared)).toBe(MIN_SDK_VERSION)
  })

  it('is not above what React Native itself requires', () => {
    // A floor higher than the framework's is a claim about this adapter, and
    // this adapter has nothing in it that needs one.
    expect(MIN_SDK_VERSION).toBeLessThanOrEqual(24)
  })
})

describe('whether the controls exist is decided at compile time', () => {
  const gradle = readFileSync(join(__dirname, '..', 'android', 'build.gradle'), 'utf8')
  const diagnostics = read(NATIVE, 'Diagnostics.kt')

  it('comes from a BuildConfig constant, not a field', () => {
    expect(diagnostics).toMatch(/val ENABLED: Boolean = BuildConfig\.PICTOR_DIAGNOSTICS/)
    // A `var` here would be exactly the runtime flag this replaced.
    expect(diagnostics).not.toMatch(/var ENABLED/)
  })

  it('is false in a release build unless the build asked for it', () => {
    expect(gradle).toMatch(/buildConfigField "boolean", "PICTOR_DIAGNOSTICS", "true"/)
    expect(gradle).toMatch(/hasProperty\("pictorDiagnostics"\) \? "true" : "false"/)
  })

  it('cannot be widened by the runtime arming flag', () => {
    const gate = read(NATIVE, 'ExportGate.kt')
    /*
      The conjunction is the whole point. `armed` scopes a conformance run
      inside a build that has the controls; it cannot add them to one that
      does not.
    */
    expect(gate).toMatch(/get\(\) = Diagnostics\.ENABLED && armed/)
  })
})

describe('no sequence of calls can arm anything in release', () => {
  const module = read(NATIVE, 'PictorVideoModule.kt')

  /** Every gate entry point the module registers. */
  const entryPoints = [...module.matchAll(/override fun (exportGate\w+)\(/g)].map((m) => m[1]!)

  /**
   * The three that stay: they report what happened and change nothing.
   *
   * Cleanup has to be provable in a shipped build — a ledger that only exists
   * in a diagnostics variant proves cleanup in the variant nobody ships.
   */
  const READ_ONLY = ['exportGateAccounting', 'exportGateHeartbeats', 'exportGateLiveTemporaries']

  it('found the gate surface it is meant to be checking', () => {
    expect(entryPoints.length).toBeGreaterThan(20)
    for (const name of READ_ONLY) expect(entryPoints).toContain(name)
  })

  /** The body's first real statement, with comments and blank lines removed. */
  const firstStatementOf = (name: string): string => {
    const start = module.indexOf(`override fun ${name}(`)
    expect(start).toBeGreaterThan(-1)
    const after = module.slice(start)
    // The signature can span many lines; the body starts at the first brace
    // that closes it.
    const opener = after.indexOf('{')
    expect(opener).toBeGreaterThan(-1)
    for (const raw of after.slice(opener + 1).split('\n')) {
      const line = raw.trim()
      if (line === '' || line.startsWith('//') || line.startsWith('/*') || line.startsWith('*')) {
        continue
      }
      return line
    }
    return ''
  }

  it.each(
    [...new Set(entryPoints)].filter((name) => !READ_ONLY.includes(name)),
  )('%s refuses on its first statement without the build constant', (name) => {
    // First statement, not merely present somewhere: a guard that runs after
    // the work is not a guard.
    expect(firstStatementOf(name)).toMatch(/^if \(!Diagnostics\.ENABLED\) return/)
  })

  it.each(READ_ONLY)('%s stays available and only reads counters', (name) => {
    const start = module.indexOf(`override fun ${name}(`)
    const body = module.slice(start, start + 400)
    expect(body).not.toMatch(/Diagnostics\.ENABLED/)
    // Reads only: nothing here sets a fault, a hold or a flag.
    expect(body).not.toMatch(/publishFault\s*=|provenance\s*=|stallAfterFrames\s*=|armed\s*=/)
  })
})

describe('every injector is dead without the constant', () => {
  const gate = read(NATIVE, 'ExportGate.kt')

  it('cannot take a fault out of a shard descriptor', () => {
    /*
      The descriptor is JSON. Without this a release build would be one
      malformed payload away from injecting a cadence failure into a real
      user's export.
    */
    expect(gate).toMatch(/failAfterEmits = if \(diagnostics\) shard\.cadenceFailAfterEmits else -1/)
    expect(gate).toMatch(/!diagnostics -> -1/)
    expect(gate).toMatch(/overlayFailAfterDraws = if \(diagnostics\) shard\.overlayFailAfterDraws else -1/)
    expect(gate).toMatch(/if \(diagnostics && shards\.any \{ it\.failConcat \}/)
  })

  it('cannot hash provenance, at any of its four sites', () => {
    const sites = [...gate.matchAll(/diagnostics && provenance/g)]
    expect(sites.length).toBeGreaterThanOrEqual(4)
    // No unguarded read of the flag is left anywhere.
    const unguarded = [...gate.matchAll(/(?<!diagnostics && )\bprovenance\b/g)]
      .map((m) => gate.slice(Math.max(0, m.index! - 40), m.index! + 12))
      .filter((s) => !s.includes('var provenance') && !s.includes('*') && !s.includes('diagnostics &&'))
    expect(unguarded).toEqual([])
  })

  it('cannot hold the destination copy or inject a publication fault', () => {
    expect(gate).toMatch(/val injected = if \(diagnostics\) publishFault else ""/)
    expect(gate).toMatch(/hold = diagnostics && publishFault == "holdCopy"/)
  })

  it('cannot record a synthetic heartbeat', () => {
    const start = gate.indexOf('fun testBeat(')
    expect(gate.slice(start, start + 160)).toMatch(/if \(!diagnostics\) return false/)
  })
})

describe('the media sweep deletes on four conditions, not one', () => {
  const save = read(NATIVE, 'MediaStoreSave.kt')
  const body = save.slice(save.indexOf('fun sweepPending('))

  /*
    This deletes files. Each condition is restated against the row rather than
    left to the query, because a query argument is easy to get wrong and the
    cost of being wrong is removing something of the user's.
  */
  it('requires the row to still be pending', () => {
    expect(body).toMatch(/getInt\(pendingColumn\) != 1\) continue/)
  })

  it('requires this package to own it', () => {
    // Not "probably ours because of where it is".
    expect(body).toMatch(/getString\(ownerColumn\) != ours/)
  })

  it('compares the folder exactly, not by prefix', () => {
    // `Movies/PictorOther/` starts with `Movies/Pictor`.
    expect(body).toMatch(/getString\(pathColumn\) != RELATIVE_PATH_STORED/)
    expect(save).toMatch(/RELATIVE_PATH_STORED = "Movies\/Pictor\/"/)
    expect(body).not.toMatch(/startsWith\(RELATIVE_PATH/)
  })

  it('requires the name to be one this code writes', () => {
    expect(body).toMatch(/OWN_NAME\.matches/)
    const pattern = /OWN_NAME = Regex\("""\^Pictor-/
    expect(save).toMatch(pattern)
  })

  it('counts what it left alone, so the predicate is observable', () => {
    // A sweep that reports only what it removed cannot be told from one that
    // matches everything it is shown.
    expect(body).toMatch(/skipped \+= 1/)
    expect(body).toMatch(/put\("skipped", skipped\)/)
  })
})

/**
 * The preview trace cannot be armed in a shipped build.
 *
 * A source test that a JavaScript boolean is currently `false` says only that
 * nobody flipped it before committing. It says nothing about the binary: the
 * flag is a module constant, Metro does not fold it away across modules, and
 * the harness code is in the bundle either way. Someone with a debugger, or a
 * later edit, could reach it.
 *
 * The boundary that actually holds is on the native side, and it is the same
 * one the export gate uses: every trace entry point returns
 * `Diagnostics.unavailable()` unless `BuildConfig.PICTOR_DIAGNOSTICS` was true
 * at compile time. There is no call that sets it and nothing to set.
 */
describe('the preview trace is gated at compile time', () => {
  const module = read(NATIVE, 'PictorVideoModule.kt')
  const trace = read(NATIVE, 'PreviewTrace.kt')

  /** The methods the harness strip can reach. */
  const TRACE_ENTRIES = ['previewTraceArm', 'previewTraceDrain']

  it('finds the entry points, so a rename cannot make this vacuous', () => {
    for (const entry of TRACE_ENTRIES) {
      expect(module).toContain(`override fun ${entry}`)
    }
  })

  it.each(TRACE_ENTRIES)('%s refuses without compile-time diagnostics', (entry) => {
    // The body between this override and the next `override fun`.
    const start = module.indexOf(`override fun ${entry}`)
    const next = module.indexOf('override fun ', start + 10)
    const body = module.slice(start, next === -1 ? undefined : next)
    expect(body).toContain('Diagnostics.ENABLED')
    expect(body).toContain('Diagnostics.unavailable()')
  })

  it('arms only through that gate, so recording cannot start another way', () => {
    /*
      `arm` is the one door. If it returns early without diagnostics then
      `armed` stays false, and every `record`, `mark` and `put` is a volatile
      read and a return — including the sampler, which checks it on every tick.
    */
    const arm = trace.slice(trace.indexOf('fun arm('), trace.indexOf('fun reset('))
    expect(arm).toContain('if (!Diagnostics.ENABLED) return')

    const sampling = trace.slice(
      trace.indexOf('fun startSampling('),
      trace.indexOf('fun stopSampling('),
    )
    expect(sampling).toContain('if (!Diagnostics.ENABLED) return')
  })

  it('leaves no runtime path that sets the compile-time constant', () => {
    // The same claim the export gate makes: there is nothing to set.
    expect(module).not.toMatch(/Diagnostics\.ENABLED\s*=/)
    expect(trace).not.toMatch(/Diagnostics\.ENABLED\s*=/)
  })
})
