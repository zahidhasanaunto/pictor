/**
 * Types for the API-surface generator.
 *
 * Hand-written because the generator is plain ESM run by `node`, not a compiled
 * package — but its parsing is unit-tested from `@pictor-sdk/core`, so the tests
 * need a contract to check against.
 */

/** How much compatibility a name carries. Nothing is `stable` by default. */
export type Stability = 'experimental' | 'pre-1.0' | 'stable' | 'unknown'

export interface Declaration {
  /** The doc comment immediately above, or `''`. */
  doc: string
  kind: string
}

export interface Described {
  name: string
  /** `const`, `interface`, … or `<kind> via <package>` for a resolved re-export. */
  kind: string
  /** `yes`, `yes (at source)`, `—`, or `unknown` when a re-export did not resolve. */
  documented: string
  stability: Stability
}

/** Reads a workspace package's built `.d.ts`, or returns `null`. */
export type LoadTypes = (specifier: string) => string | null

export declare const PACKAGES: string[]
export declare function stabilityOf(doc: string | undefined): Stability
export declare function exportedNames(dts: string): Set<string>
export declare function reExports(dts: string): Map<string, { from: string; original: string }>
export declare function declarationOf(dts: string, name: string): Declaration | null
export declare function describe(name: string, dts: string, load: LoadTypes): Described
export declare function inventory(load: LoadTypes): string
