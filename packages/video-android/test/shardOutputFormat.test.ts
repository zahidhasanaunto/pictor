import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Every shard must encode one project-defined output format.
 *
 * Each clip is exported in its own pass and the parts are concatenated by
 * **copying samples**, which writes every part's payload under the first part's
 * track metadata. A shard that sized its output to its own source therefore
 * produced a different elementary stream, and the finished file declared one
 * format while containing several.
 *
 * Measured on a 540x960 clip beside two 1080x1920 ones, reading each
 * intermediate before concatenation:
 *
 * ```
 * shard=0  1920x1080  level=2048  csd-0 = 23 bytes  814431d8
 * shard=1  1920x1080  level=2048  csd-0 = 23 bytes  814431d8
 * shard=2   960x540   level=512   csd-0 = 22 bytes  fc6f52f4
 * ```
 *
 * A decoder configured from the declared codec-specific data cannot decode the
 * third shard's samples. It surfaced as an overlay that stopped drawing after
 * the second seam, which is the least alarming symptom it could have had.
 *
 * These are source assertions because the property is about what the Kotlin
 * says, and there is no JVM test host in this package. They are cheap and they
 * fail loudly if the invariant is written out of the effect again.
 */

const effect = readFileSync(
  join(__dirname, '..', 'android', 'src', 'main', 'java', 'dev', 'pictor', 'video', 'SkiaPassThroughEffect.kt'),
  'utf8',
)
const gate = readFileSync(
  join(__dirname, '..', 'android', 'src', 'main', 'java', 'dev', 'pictor', 'video', 'ExportGate.kt'),
  'utf8',
)

describe('the effect outputs the project size, not its input size', () => {
  it('returns the project output dimensions from configure', () => {
    expect(effect).toMatch(/return Size\(outputWidth,\s*outputHeight\)/)
  })

  it('never returns the input dimensions from configure', () => {
    // The exact shape of the defect: `Size(inputWidth, inputHeight)` makes each
    // shard adopt its own source's size.
    expect(effect).not.toMatch(/return Size\(inputWidth,\s*inputHeight\)/)
  })

  it('derives the output from the project, not from the input', () => {
    expect(effect).toMatch(/outputWidth = projectWidth/)
    expect(effect).toMatch(/outputHeight = projectHeight/)
  })

  it('still takes the project size from the compiled scene', () => {
    // The export contract supplies it; the input is only the fallback for a
    // caller that compiled no program.
    expect(effect).toMatch(/projectWidth = sceneProgram\?\.projectWidth/)
  })
})

describe('concatenation refuses incompatible shards', () => {
  it('compares every part against the first before copying samples', () => {
    expect(gate).toMatch(/firstFormatMismatch\(intermediates, shards\)/)
  })

  it('checks the fields a sample copy silently reinterprets', () => {
    for (const key of [
      'KEY_WIDTH',
      'KEY_HEIGHT',
      'KEY_ROTATION',
      'KEY_PROFILE',
      'KEY_LEVEL',
      'KEY_COLOR_RANGE',
      'KEY_COLOR_STANDARD',
      'KEY_COLOR_TRANSFER',
    ]) {
      expect(gate).toContain(key)
    }
    // Codec-specific data compared byte for byte, not by length.
    expect(gate).toMatch(/contentEquals/)
  })

  it('names the clip rather than failing anonymously', () => {
    // "the export failed" is not something anyone can act on.
    expect(gate).toMatch(/"clip " \+ \(i \+ 1\)/)
  })

  it('refuses instead of continuing', () => {
    expect(gate).toMatch(/if \(mismatch != null\) \{\s*\n\s*return failed\(mismatch/)
  })
})

describe('the orientation convention survives', () => {
  it('still carries the rotation hint onto the final muxer', () => {
    const mux = readFileSync(
      join(__dirname, '..', 'android', 'src', 'main', 'java', 'dev', 'pictor', 'video', 'GateMux.kt'),
      'utf8',
    )
    // Coded dimensions plus rotation metadata, displaying as the project's
    // orientation. Dropping this made a portrait project export as landscape.
    expect(mux).toMatch(/setOrientationHint\(rotation\)/)
    expect(mux).toMatch(/MediaFormat\.KEY_ROTATION/)
  })
})
