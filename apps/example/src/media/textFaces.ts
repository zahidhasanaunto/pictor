/**
 * Which faces this app declares, as data.
 *
 * Separate from `textEditing` so that knowing *what* the faces are does not
 * require loading Skia. A test that only wants to assert the shipped list is
 * empty should not drag a graphics engine in behind it — and in this repo it
 * cannot, because the example's test transform rejects the chain.
 */

export interface HostFace {
  id: string
  family: string
  label: string
  source: string
}

/*
  Empty: the app bundles no custom faces, so the shipped picker offers System
  alone. Adding one here is all it takes.
*/
export const PRODUCTION_FACES: readonly HostFace[] = []

/**
 * Two faces that exist only to exercise the sheet's font states.
 *
 * A gate cannot prove "Loading font: X" or "Font unavailable: X" against a
 * catalog with one always-ready face in it, and shipping a real asset to create
 * those states would mean shipping a font that might fail on someone else's
 * device for reasons unrelated to the test.
 *
 * So: one face that stays pending until the gate releases it, and one whose
 * loader always rejects. Both are registered **only** when diagnostics ask for
 * them, and `productionFaces` is asserted to contain neither.
 */
export const GATE_DEFERRED: HostFace = {
  id: 'gate-deferred',
  family: 'GateDeferred',
  label: 'Gate Deferred',
  source: 'gate://deferred',
}

export const GATE_REJECTING: HostFace = {
  id: 'gate-rejecting',
  family: 'GateRejecting',
  label: 'Gate Rejecting',
  source: 'gate://rejecting',
}


/**
 * The faces a build declares, before the store adds the guaranteed system one.
 *
 * The composed catalog is this plus `SYSTEM_FACE`, which the store registers
 * synchronously. So a diagnostics-off snapshot must contain exactly one face —
 * and that is asserted on the device, where the composition actually happens,
 * rather than inferred from this list being empty.
 */
export function composeFaces(diagnostics: boolean): readonly HostFace[] {
  return diagnostics ? [...PRODUCTION_FACES, GATE_DEFERRED, GATE_REJECTING] : PRODUCTION_FACES
}
