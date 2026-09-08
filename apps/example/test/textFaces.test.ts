import { describe, expect, it } from 'vitest'
import {
  GATE_DEFERRED,
  GATE_REJECTING,
  PRODUCTION_FACES,
} from '../src/media/textFaces'

/**
 * The gate's faces must not reach a shipped build.
 *
 * They exist to put the sheet into `pending` and `missing`, which a catalog of
 * one always-ready face cannot do. That is worth having and worth fencing: a
 * face called "Gate Rejecting" appearing in someone's font picker would be a
 * diagnostics leak that looks like a product bug.
 */

describe('the production face list', () => {
  it('contains neither gate face', () => {
    const ids = PRODUCTION_FACES.map((f) => f.id)
    expect(ids).not.toContain(GATE_DEFERRED.id)
    expect(ids).not.toContain(GATE_REJECTING.id)
  })

  it('ships no custom faces at all, so the picker offers System alone', () => {
    // Adding one here is a deliberate act; this notices it happening by
    // accident.
    expect(PRODUCTION_FACES).toHaveLength(0)
  })
})

describe('the gate faces', () => {
  it('declare families of their own, not the system family', () => {
    /*
      The deferred face's *bytes* are the system typeface, but its identity is
      its own — the provider registers it under `GateDeferred`, because that is
      what the document stores and what layout asks for. A face that resolved to
      the system family would make the gate pass while proving nothing.
    */
    expect(GATE_DEFERRED.family).toBe('GateDeferred')
    expect(GATE_DEFERRED.family).not.toBe('System')
    expect(GATE_REJECTING.family).toBe('GateRejecting')
  })

  it('have labels distinct from their identities', () => {
    // The sheet shows the label; the document stores the id.
    expect(GATE_DEFERRED.label).not.toBe(GATE_DEFERRED.id)
    expect(GATE_REJECTING.label).not.toBe(GATE_REJECTING.id)
  })
})
