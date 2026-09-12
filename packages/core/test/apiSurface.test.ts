import { describe, expect, it } from 'vitest'
// The generator is plain ESM under scripts/, imported here because core's test
// environment is the only one that is plain Node.
import {
  declarationOf,
  describe as describeName,
  exportedNames,
  inventory,
  reExports,
  stabilityOf,
} from '../../../scripts/api-surface.mjs'

/**
 * Regression fixtures for the API-surface generator.
 *
 * The inventory is the compatibility contract, and it is produced by parsing
 * `.d.ts` with regular expressions — which has already been wrong twice, both
 * times in the direction of *over*-reporting: a doc-comment lookup that matched
 * a comment from far earlier in the file, and a re-export credited as
 * documented without anyone reading its source. Both failures made the numbers
 * look better than the truth, which is the worst way for an audit tool to fail.
 */

const noop = () => null

describe('exportedNames', () => {
  it('reads plain, type-only and aliased exports', () => {
    const dts = `
      export { a, type B, c as d } from './x'
      export { e };
    `
    expect([...exportedNames(dts)].sort()).toEqual(['B', 'a', 'd', 'e'])
  })
})

describe('declarationOf', () => {
  it('takes only the comment immediately above the declaration', () => {
    // The bug this pins: an anchored backwards regex matches the *earliest*
    // `/**` that can reach the declaration, swallowing every comment between.
    const dts = `
/** Belongs to something else entirely. @experimental */
declare const unrelated: number;
declare const target: number;
`
    expect(declarationOf(dts, 'target')).toEqual({ doc: '', kind: 'const' })
    expect(declarationOf(dts, 'unrelated')?.doc).toContain('something else')
  })

  it('accepts a comment separated only by whitespace', () => {
    const dts = `
/** The real doc. */

declare function target(): void;
`
    expect(declarationOf(dts, 'target')?.doc).toContain('The real doc')
  })

  it('rejects a run of comments as one doc', () => {
    const dts = `
/** First. */
/** Second. */
declare const target: number;
`
    // Only the adjacent one, never both concatenated.
    expect(declarationOf(dts, 'target')?.doc).toBe('/** Second. */')
  })

  it('returns null for a name that is not declared locally', () => {
    expect(declarationOf('declare const other: number;', 'target')).toBeNull()
  })
})

describe('stabilityOf', () => {
  it('never calls anything stable by default', () => {
    // The repository says the API is experimental until 1.0, so absence of a
    // tag cannot mean a compatibility guarantee.
    expect(stabilityOf('')).toBe('pre-1.0')
    expect(stabilityOf('/** Just a description. */')).toBe('pre-1.0')
    expect(stabilityOf(undefined)).toBe('pre-1.0')
  })

  it('honours an explicit tag', () => {
    expect(stabilityOf('/** @experimental */')).toBe('experimental')
    expect(stabilityOf('/** @stable */')).toBe('stable')
  })

  it('treats experimental as the stronger claim when both appear', () => {
    expect(stabilityOf('/** @stable @experimental */')).toBe('experimental')
  })
})

describe('reExports', () => {
  it('maps the exported name to the name to look up at the source', () => {
    // `export { A as B }` must be resolved in the source as A, not B.
    const dts = `export { A as B, C, type D } from '@pictor-sdk/core'`
    const map = reExports(dts)
    expect(map.get('B')).toEqual({ from: '@pictor-sdk/core', original: 'A' })
    expect(map.get('C')).toEqual({ from: '@pictor-sdk/core', original: 'C' })
    expect(map.get('D')).toEqual({ from: '@pictor-sdk/core', original: 'D' })
  })

  it('ignores a local export block with no source', () => {
    expect(reExports('export { a, b }').size).toBe(0)
  })
})

describe('describe — re-exports are resolved, never credited blindly', () => {
  const forwarding = `export { Thing } from '@pictor-sdk/core'`

  it('inherits documentation and stability from the source declaration', () => {
    const source = `
/** What it is. @experimental */
declare const Thing: number;
`
    expect(describeName('Thing', forwarding, () => source)).toEqual({
      name: 'Thing',
      kind: 'const via @pictor-sdk/core',
      documented: 'yes (at source)',
      stability: 'experimental',
    })
  })

  it('reports an undocumented source as undocumented', () => {
    // The finding this pins: a forwarded name used to count as documented
    // whatever its source looked like, so forwarding laundered a gap.
    const source = `declare const Thing: number;`
    expect(describeName('Thing', forwarding, () => source)).toMatchObject({
      documented: '—',
      stability: 'pre-1.0',
    })
  })

  it('reports unknown when the source package cannot be loaded', () => {
    expect(describeName('Thing', forwarding, noop)).toMatchObject({
      documented: 'unknown',
      stability: 'unknown',
    })
  })

  it('reports unknown when the source lacks the declaration', () => {
    const source = `declare const SomethingElse: number;`
    expect(describeName('Thing', forwarding, () => source)).toMatchObject({
      documented: 'unknown',
      stability: 'unknown',
    })
  })

  it('resolves through an alias to the original name', () => {
    const aliased = `export { Original as Renamed } from '@pictor-sdk/core'`
    const source = `
/** Documented at its real name. */
declare const Original: number;
`
    expect(describeName('Renamed', aliased, () => source)).toMatchObject({
      documented: 'yes (at source)',
    })
  })

  it('prefers a local declaration over a same-named re-export', () => {
    const dts = `
/** The local one. @stable */
declare const Thing: number;
export { Thing } from '@pictor-sdk/core';
`
    expect(describeName('Thing', dts, () => `declare const Thing: number;`)).toMatchObject({
      kind: 'const',
      stability: 'stable',
    })
  })
})

describe('inventory', () => {
  it('refuses to report on packages that have not been built', () => {
    // Rather than silently emitting an empty, passing surface.
    expect(() => inventory(noop)).toThrow(/pnpm build/)
  })
})
