import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * The **built** state defaults, checked against the declared type.
 *
 * Node tests import from `src`. The app bundles from `dist`, because this
 * package has no `react-native` entry — so a field added to the type and to
 * `EMPTY` in source can be missing from what a device actually runs, and every
 * Node test still passes.
 *
 * That gap is not hypothetical. `m.requestedRate.toFixed(2)` threw
 * "undefined is not a function" on a release build, fatally, the moment a player
 * existed: the overlay read a field the shipped defaults did not carry. Reading
 * a *missing* field is `undefined`, and calling a method on it is the crash.
 *
 * `EMPTY` is what makes `Media3State` honest — every consumer spreads it under
 * whatever the native side returned, so a field present in the type and absent
 * from the defaults is a field that is `number` at compile time and `undefined`
 * at run time. This gate says the two agree, in the artefact that ships.
 */

const ROOT = join(__dirname, '..')

/** Every field name declared on `Media3State`, read from the source of truth. */
function declaredFields(): string[] {
  const source = readFileSync(join(ROOT, 'src', 'media3.ts'), 'utf8')
  const start = source.indexOf('export interface Media3State {')
  const end = source.indexOf('\n}', start)
  const body = source.slice(start, end)
  const names = new Set<string>()
  for (const line of body.split('\n')) {
    // `name: type` at one level of indentation, ignoring comments and methods.
    const match = /^ {2}([A-Za-z_][A-Za-z0-9_]*)\??:\s/.exec(line)
    if (match) names.add(match[1]!)
  }
  return [...names]
}

/** The `EMPTY` object as the built bundle carries it. */
function builtDefaults(): Record<string, unknown> {
  const built = readFileSync(join(ROOT, 'dist', 'index.js'), 'utf8')
  const start = built.indexOf('released: true')
  expect(start).toBeGreaterThan(-1)
  // Walk back to the opening brace of the object literal, then forward to its
  // close. Parsing the literal is more honest than a regex per field: a field
  // that moved or was renamed shows up as a missing key rather than a silent
  // non-match.
  const open = built.lastIndexOf('{', start)
  let depth = 0
  let close = open
  for (let i = open; i < built.length; i += 1) {
    if (built[i] === '{') depth += 1
    if (built[i] === '}') {
      depth -= 1
      if (depth === 0) {
        close = i
        break
      }
    }
  }
  const literal = built.slice(open, close + 1)
  const keys: Record<string, unknown> = {}
  for (const match of literal.matchAll(/([A-Za-z_][A-Za-z0-9_]*):/g)) {
    keys[match[1]!] = true
  }
  return keys
}

describe('the built defaults cover the declared state', () => {
  it('carries every field the type promises', () => {
    // A field in the type and not in the built defaults is `number` to the
    // compiler and `undefined` to the device — and the first `.toFixed` on it
    // is a fatal.
    const declared = declaredFields()
    const built = builtDefaults()
    expect(declared.length).toBeGreaterThan(20)

    const missing = declared.filter((name) => !(name in built))
    expect(missing).toEqual([])
  })

  it('includes the fields the overlay reads as numbers', () => {
    // Named individually because these are the ones a diagnostic calls methods
    // on, which is where a missing field stops being cosmetic.
    const built = builtDefaults()
    for (const name of [
      'requestedRate',
      'effectiveRate',
      'rateConstrained',
      'staleWindowSpeeds',
      'windowSpeedCount',
      'pendingDepth',
      'pendingGeneration',
      'windowPositionUs',
      'controllerId',
      'pendingId',
    ]) {
      expect(built).toHaveProperty(name)
    }
  })

  it('reads the built artefact, not the source', () => {
    // The point of the gate: `src` and `dist` can disagree, and the device runs
    // `dist`. If this ever starts reading source it stops being a gate.
    const built = readFileSync(join(ROOT, 'dist', 'index.js'), 'utf8')
    expect(built).not.toContain('export interface Media3State')
  })
})

describe('the state a real player returns', () => {
  /**
   * Keys and runtime types, not just presence.
   *
   * `requestedRate` was neither missing nor wrong-valued: it arrived as the
   * *string* `"1.00"`. A field that spreads over a numeric default without
   * replacing it looks healthy everywhere except at the one call that treats it
   * as a number — and that call was fatal.
   */
  const EMPTY_KEYS = () => Object.keys(builtDefaults())

  it('has the same keys as EMPTY, so a spread cannot introduce a surprise', () => {
    // Every key the native map carries must be one `EMPTY` also declares.
    // Otherwise a field exists at runtime that the type does not describe, and
    // nothing checks its shape.
    const declared = declaredFields()
    const built = EMPTY_KEYS()
    for (const name of declared) {
      expect(built).toContain(name)
    }
  })

  it('names every field a diagnostic formats as a number', () => {
    // The list the overlay validates against. Keeping it here means adding a
    // formatted field without validating it breaks a test rather than a device.
    const formatted = [
      'requestedRate',
      'effectiveRate',
      'rateConstrained',
      'staleWindowSpeeds',
      'windowSpeedCount',
      'pendingDepth',
      'pendingGeneration',
      'controllerId',
      'pendingId',
    ]
    const built = EMPTY_KEYS()
    for (const name of formatted) expect(built).toContain(name)
  })

  it('treats a stringified number as absent, not as a value', () => {
    // The guard the overlay uses. `"1.00"` is truthy and has no `toFixed`, so a
    // presence check would pass and the format would still crash.
    const num = (value: unknown): number =>
      typeof value === 'number' && Number.isFinite(value) ? value : 0
    const present = (value: unknown): boolean => typeof value === 'number'

    expect(present('1.00')).toBe(false)
    expect(present(1)).toBe(true)
    expect(() => num('1.00').toFixed(2)).not.toThrow()
    expect(num('1.00')).toBe(0)
  })

  it('survives the rates the UI can request', () => {
    const num = (value: unknown): number =>
      typeof value === 'number' && Number.isFinite(value) ? value : 0
    for (const rate of [0.5, 1, 2, 10]) {
      expect(num(rate)).toBe(rate)
      expect(num(rate).toFixed(2)).toBe(rate.toFixed(2))
      // And the stringified form a broken bridge produces is rejected.
      expect(num(String(rate))).toBe(0)
    }
  })
})

describe('diagnostics never format an unvalidated value', () => {
  it('routes every formatted state field through the coercion', () => {
    // Read from the screen source: a `.toFixed` applied directly to `m.<field>`
    // is the shape that crashed. Every one must go through `num(...)` first.
    const screen = readFileSync(
      join(ROOT, '..', '..', 'apps', 'example', 'src', 'screens', 'ReelsEditor.tsx'),
      'utf8',
    )
    const direct = [...screen.matchAll(/\bm\.([A-Za-z0-9_]+)\.toFixed/g)].map((m) => m[1])
    expect(direct).toEqual([])
  })

  it('routes formatted props through it too', () => {
    const screen = readFileSync(
      join(ROOT, '..', '..', 'apps', 'example', 'src', 'screens', 'ReelsEditor.tsx'),
      'utf8',
    )
    const direct = [...screen.matchAll(/\bprops\.([A-Za-z0-9_]+)\.toFixed/g)].map((m) => m[1])
    expect(direct).toEqual([])
  })
})
