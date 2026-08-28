import { describe, expect, it } from 'vitest'
import {
  deserializeVideo,
  equalValue,
  isJsonValue,
  isValidProject,
  MAX_JSON_DEPTH,
  reduceVideo,
  validateProject,
  VideoDeserializeError,
  type VideoClip,
  type VideoProject,
} from '../src'
import { clip, project, SEC } from './helpers'

/**
 * Validation totality.
 *
 * `validateProject` is documented as returning findings rather than throwing,
 * and `deserializeVideo` promises that an unusable document becomes a
 * `VideoDeserializeError` listing every reason. Both promises were false for
 * one very ordinary input: a project envelope with `clips: [null]`. The nested
 * validators were typed `(clip: VideoClip)` and trusted it, so the first field
 * read threw a `TypeError` straight through the boundary that exists to stop
 * exactly that.
 *
 * Types are a claim about what *should* arrive, not a check on what does. Every
 * validator below takes `unknown` and guards, and these tests come at it from
 * both ends: a named matrix of the shapes a hand-written or corrupted document
 * actually contains, and a generated sweep for the ones nobody thought to name.
 */

/** The values a malformed document puts where an object belongs. */
const HOSTILE: Array<[string, unknown]> = [
  ['null', null],
  ['undefined', undefined],
  ['zero', 0],
  ['number', 42],
  ['empty string', ''],
  ['string', 'clip'],
  ['false', false],
  ['true', true],
  ['empty array', []],
  ['array of nulls', [null]],
  ['nested array', [[1, 2]]],
  ['empty object', {}],
  ['wrong-typed object', { id: 5, kind: [], sourceIn: 'x', sourceOut: {}, speed: null }],
  ['object with null transform', { id: 'a', transform: null }],
]

describe('validateProject never throws, whatever the document holds', () => {
  it.each(HOSTILE)('survives %s in clips', (_label, value) => {
    const p = { ...project(), clips: [value] } as unknown as VideoProject
    expect(() => validateProject(p)).not.toThrow()
    expect(validateProject(p).length).toBeGreaterThan(0)
  })

  it.each(HOSTILE)('survives %s in overlays', (_label, value) => {
    const p = { ...project(), overlays: [value] } as unknown as VideoProject
    expect(() => validateProject(p)).not.toThrow()
    expect(validateProject(p).length).toBeGreaterThan(0)
  })

  it.each(HOSTILE)('survives %s in audio', (_label, value) => {
    const p = { ...project(), audio: [value] } as unknown as VideoProject
    expect(() => validateProject(p)).not.toThrow()
    expect(validateProject(p).length).toBeGreaterThan(0)
  })

  it.each(HOSTILE)('survives %s as a clip transform', (_label, value) => {
    const p = { ...project(), clips: [{ ...clip('a', 4), transform: value }] } as unknown as VideoProject
    expect(() => validateProject(p)).not.toThrow()
  })

  it.each(HOSTILE)('survives %s as clip metadata', (_label, value) => {
    const p = { ...project(), clips: [{ ...clip('a', 4), metadata: value }] } as unknown as VideoProject
    expect(() => validateProject(p)).not.toThrow()
  })

  it.each(HOSTILE)('survives %s as a background', (_label, value) => {
    const p = { ...project(), background: value } as unknown as VideoProject
    expect(() => validateProject(p)).not.toThrow()
  })

  it.each(HOSTILE)('survives %s as the whole project', (_label, value) => {
    expect(() => validateProject(value as VideoProject)).not.toThrow()
    expect(validateProject(value as VideoProject).length).toBeGreaterThan(0)
  })

  it.each(HOSTILE)('survives %s in place of the clips array itself', (_label, value) => {
    for (const key of ['clips', 'overlays', 'audio'] as const) {
      const p = { ...project(), [key]: value } as unknown as VideoProject
      expect(() => validateProject(p), `${key} = ${String(value)}`).not.toThrow()
    }
  })

  it('reports a path for every finding, even on nonsense', () => {
    const p = { ...project(), clips: [null, 7, {}] } as unknown as VideoProject
    const issues = validateProject(p)
    expect(issues.length).toBeGreaterThan(0)
    for (const issue of issues) {
      expect(typeof issue.path).toBe('string')
      expect(issue.message.length).toBeGreaterThan(0)
    }
    // Findings stay addressable: a caller can tell which item was bad.
    expect(issues.map((i) => i.path)).toContain('clips[0]')
  })
})

describe('deserializeVideo turns every malformed document into its own error', () => {
  const documents: Array<[string, string]> = [
    ['a null clip', JSON.stringify({ ...project(), clips: [null] })],
    ['a primitive clip', JSON.stringify({ ...project(), clips: ['a.mp4'] })],
    ['a null overlay', JSON.stringify({ ...project(), overlays: [null] })],
    ['a null audio item', JSON.stringify({ ...project(), audio: [null] })],
    ['a null transform', JSON.stringify({ ...project(), clips: [{ ...clip('a', 4), transform: null }] })],
    ['null metadata', JSON.stringify({ ...project(), clips: [{ ...clip('a', 4), metadata: null }] })],
    ['clips that are not an array', JSON.stringify({ ...project(), clips: 'none' })],
    ['a null background', JSON.stringify({ ...project(), background: null })],
    ['a bare array', '[]'],
    ['a bare number', '7'],
    ['a bare string', '"project"'],
    ['null', 'null'],
    ['an empty object', '{}'],
    ['not JSON at all', '{ clips: '],
  ]

  it.each(documents)('rejects %s as a VideoDeserializeError', (_label, json) => {
    expect(() => deserializeVideo(json)).toThrow(VideoDeserializeError)
  })

  it('still loads a good document', () => {
    const good = { ...project({ clips: [clip('a', 4)] }) }
    expect(deserializeVideo(JSON.stringify(good)).clips).toHaveLength(1)
  })
})

describe('the reducer does not inherit the crash through its post-condition', () => {
  it('refuses a malformed add instead of throwing from validation', () => {
    // `guard` calls `isValidProject` on the candidate, so a validator that
    // throws on a malformed item takes the reducer down with it.
    const before = project({ clips: [clip('a', 4)] })
    for (const [, value] of HOSTILE) {
      expect(() => reduceVideo(before, { type: 'clip/add', clip: value as VideoClip })).not.toThrow()
      expect(reduceVideo(before, { type: 'clip/add', clip: value as VideoClip })).toBe(before)
    }
  })

  it('keeps working on a project that already holds a malformed item', () => {
    // An already-invalid project is passed through rather than frozen, so the
    // validator still has to survive being run on it.
    const broken = { ...project(), clips: [null] } as unknown as VideoProject
    expect(() => reduceVideo(broken, { type: 'project/patch', patch: { fps: 60 } })).not.toThrow()
    expect(isValidProject(broken)).toBe(false)
  })
})

describe('a generated sweep, for the shapes nobody thought to name', () => {
  /** Deterministic pseudo-random JSON. Seeded so a failure is reproducible. */
  function makeValue(seed: number, depth: number): unknown {
    const r = (n: number) => (seed * 2654435761 + n * 40503) % 97
    if (depth > 2) return r(1) % 2 === 0 ? null : r(2)
    switch (r(3) % 8) {
      case 0:
        return null
      case 1:
        return r(4)
      case 2:
        return `s${r(5)}`
      case 3:
        return r(6) % 2 === 0
      case 4:
        return [makeValue(seed + 1, depth + 1), makeValue(seed + 2, depth + 1)]
      case 5:
        return {}
      case 6:
        return { id: makeValue(seed + 3, depth + 1), transform: makeValue(seed + 4, depth + 1) }
      default:
        return {
          id: `x${r(7)}`,
          kind: makeValue(seed + 5, depth + 1),
          metadata: makeValue(seed + 6, depth + 1),
          sourceIn: makeValue(seed + 7, depth + 1),
          sourceOut: makeValue(seed + 8, depth + 1),
          transform: makeValue(seed + 9, depth + 1),
          data: makeValue(seed + 10, depth + 1),
        }
    }
  }

  it('never throws for 400 generated documents', () => {
    for (let seed = 0; seed < 400; seed++) {
      const candidate = {
        id: makeValue(seed, 1),
        size: makeValue(seed + 11, 1),
        fps: makeValue(seed + 12, 1),
        background: makeValue(seed + 13, 1),
        clips: [makeValue(seed + 14, 0), makeValue(seed + 15, 0)],
        overlays: [makeValue(seed + 16, 0)],
        audio: [makeValue(seed + 17, 0)],
        schemaVersion: makeValue(seed + 18, 1),
        meta: makeValue(seed + 19, 1),
      } as unknown as VideoProject
      expect(() => validateProject(candidate), `seed ${seed}`).not.toThrow()
    }
  })

  it('and rejects every one of them, since none is a project', () => {
    for (let seed = 0; seed < 400; seed++) {
      const json = JSON.stringify({ clips: [makeValue(seed, 0)], schemaVersion: 2 })
      expect(() => deserializeVideo(json), `seed ${seed}`).toThrow(VideoDeserializeError)
    }
  })

  it('bounds nesting rather than recursing until the stack gives out', () => {
    // Asserted as a contract, not as "it did not crash here". Whether a given
    // depth overflows depends on the stack the host gives us — vitest runs in a
    // worker thread with a larger one than the main thread a React Native host
    // uses, so a crash test passes in CI and fails on a phone.
    const nest = (n: number): unknown => {
      let value: unknown = 1
      for (let i = 0; i < n; i++) value = { next: value }
      return value
    }
    expect(isJsonValue(nest(MAX_JSON_DEPTH - 2))).toBe(true)
    expect(isJsonValue(nest(MAX_JSON_DEPTH + 5))).toBe(false)
    expect(equalValue(nest(MAX_JSON_DEPTH + 5), nest(MAX_JSON_DEPTH + 5))).toBe(false)

    // And the payload reaches validation as a finding, not an exception.
    const p = { ...project(), clips: [{ ...clip('a', 4), meta: nest(5_000) }] } as unknown as VideoProject
    expect(() => validateProject(p)).not.toThrow()
    expect(validateProject(p).map((i) => i.path)).toContain('clips[0].meta')
  })

  it('survives a cycle reaching it through a live project', () => {
    const cyclic: Record<string, unknown> = { id: 'a' }
    cyclic.self = cyclic
    const p = { ...project(), clips: [{ ...clip('a', 4), meta: cyclic }] } as unknown as VideoProject
    expect(() => validateProject(p)).not.toThrow()
    expect(validateProject(p).map((i) => i.path)).toContain('clips[0].meta')
  })
})

describe('a valid project is still valid, and still cheap to say so', () => {
  it('accepts the ordinary case unchanged', () => {
    expect(isValidProject(project({ clips: [clip('a', 6), clip('b', 4)] }))).toBe(true)
  })

  it('reports nothing for a project with empty arrays', () => {
    expect(validateProject(project())).toEqual([])
  })

  it('does not confuse a legitimately empty timeline with a broken one', () => {
    const p = project({ clips: [], overlays: [], audio: [] })
    expect(isValidProject(p)).toBe(true)
    expect(validateProject({ ...p, clips: [clip('a', 1)] })).toEqual([])
    expect(SEC).toBe(1_000_000)
  })
})
