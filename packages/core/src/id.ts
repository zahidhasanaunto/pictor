let counter = 0

/**
 * Collision-safe-enough id generator without a dependency.
 * DECISION: no uuid dep (CLAUDE.md: new runtime deps need approval); a
 * timestamp + counter + random suffix is plenty for layer ids.
 */
export function createId(prefix = 'l'): string {
  counter = (counter + 1) % 0xffff
  return `${prefix}_${Date.now().toString(36)}${counter.toString(36)}${Math.random()
    .toString(36)
    .slice(2, 8)}`
}
