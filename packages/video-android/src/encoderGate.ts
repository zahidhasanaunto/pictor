import { requireNative } from './player'

/**
 * The AAC encoder's frozen behaviour, re-measurable on demand.
 *
 * The encode loop is 16% of a preview preparation and was 89% of it before it
 * was rewritten. That rewrite was checked against a baseline of natively
 * generated PCM fixtures — inputs that are formulas rather than files, so the
 * two halves of the comparison cannot drift apart — and the check was exact:
 * access-unit count, payload bytes, payload hash, CSD, timestamps, decoded
 * frame count, RMS and transient positions all matched.
 *
 * This is the door to that. Diagnostics-gated in native, so a release build
 * without them refuses.
 *
 * @experimental
 */

/** @experimental */
export interface EncoderGateResult {
  ok: boolean
  fixture?: string
  /** Compressed shape. */
  units?: number
  payloadBytes?: number
  payloadHash?: number
  csd0?: number
  firstUs?: number
  lastUs?: number
  headTimestamps?: number[]
  /** Decoded result. */
  decodedFrames?: number
  decodedRms?: number
  peak?: number
  markerPositionsMs?: number[]
  expectedMarkersMs?: number[]
  /** What it cost. */
  encodeMs?: number
  inputFrames?: number
  fileBytes?: number
  error?: string
}

/** The fixtures the gate can run. @experimental */
export const ENCODER_GATE_FIXTURES = [
  'short',
  'acceptance',
  'silence',
  'saturated',
  'markers',
] as const

/**
 * Encode one fixture and describe the result completely.
 *
 * Never throws: a gate that is unavailable is an answer.
 *
 * @experimental
 */
export function runEncoderGate(fixture: string, maxInputSize = 65536): EncoderGateResult {
  try {
    return JSON.parse(requireNative().encoderGateRun(fixture, maxInputSize)) as EncoderGateResult
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}
