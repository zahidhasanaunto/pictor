import { createRegistry, POST_PROFILE } from '@pictor-sdk/core'
import { describe, expect, it } from 'vitest'
import { classicLuts, lutsClassic } from '../src'

describe('luts-classic pack', () => {
  it('ships 12 looks with unique ids and resolvable sources', () => {
    expect(classicLuts).toHaveLength(12)
    expect(new Set(classicLuts.map((l) => l.id)).size).toBe(12)
    for (const lut of classicLuts) {
      expect(lut.source).toBeTruthy()
      expect(lut.size).toBe(64)
      expect(lut.label.length).toBeGreaterThan(0)
    }
  })

  it('registers cleanly as a plugin', () => {
    const registry = createRegistry(POST_PROFILE, [lutsClassic])
    expect(registry.luts.map((l) => l.id)).toEqual(classicLuts.map((l) => l.id))
  })

  it('uses no trademarked filter names (invariant 8)', () => {
    const banned = ['clarendon', 'juno', 'gingham', 'lark', 'ludwig', 'valencia', 'instagram']
    for (const lut of classicLuts) {
      for (const name of banned) {
        expect(lut.id.toLowerCase()).not.toContain(name)
        expect(lut.label.toLowerCase()).not.toContain(name)
      }
    }
  })
})
