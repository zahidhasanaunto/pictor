#!/usr/bin/env node
/*
  Are the overlays in the exported pixels?

  A decoded-output check, because every artifact upstream of the pixels can look
  right while the pixels do not: the raster stages with real alpha, the program
  selects the segments, native logs a draw, and none of that is the file anyone
  plays.

  ## Why this exists as a script rather than a unit test

  It needs a real encoded file and a decoder. The packages' tests run in Node
  with Skia mocked and cannot produce a glyph, let alone encode one. What can be
  checked in the repository is the arithmetic; what can only be checked here is
  whether the export carries the overlay.

  ## The failure this is written against

  Not a missing overlay — a missing *frame*. An earlier run of this check by
  hand asked ffmpeg for a source frame at 12 s of a 10-second clip. ffmpeg
  wrote nothing, the previous iteration's file was still on disk, and the
  comparison read it: a stale frame against itself, reported as "identical",
  reported in turn as "the text is not in the export". It was in the export.

  So every extraction here is checked for the exact byte count a frame of the
  stated size must have, and a short read fails the run rather than quietly
  seeding the next comparison. `rm` before each extraction, size assertion
  after, and the comparison only if both sides are whole.

  ## Usage

    node scripts/check-export-overlays.mjs <export.mp4> <spec.json>

  where the spec is `{ width, height, probes: [{ atS, source, sourceAtS, expect
  }] }` and `expect` is `'overlay'` or `'clean'`. A probe expecting an overlay
  must differ from its source in more pixels than `MIN_OVERLAY_PIXELS`; one
  expecting none must differ in fewer than `MAX_CLEAN_PIXELS`.
*/
import { execFileSync } from 'node:child_process'
import { readFileSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

/**
 * How different a pixel must be to count.
 *
 * Above the codec's own noise between two encodes of the same content, which
 * measured at 3 to 7 levels on this footage, and far below a composited glyph.
 */
const DIFFERENT = 60

/**
 * Pixels that must differ where an overlay is expected.
 *
 * A short white word rasterises to a few thousand opaque pixels; the smallest
 * measured here was 6,488. Set well under that so a thinner overlay still
 * passes, and well over the zero a clean frame produces.
 */
const MIN_OVERLAY_PIXELS = 500

/** Pixels that may differ where no overlay is expected. Codec noise only. */
const MAX_CLEAN_PIXELS = 50

const [file, specPath] = process.argv.slice(2)
if (!file || !specPath) {
  console.error('usage: check-export-overlays.mjs <export.mp4> <spec.json>')
  process.exit(2)
}
const spec = JSON.parse(readFileSync(specPath, 'utf8'))
const expectedBytes = spec.width * spec.height
const work = tmpdir()

/** One decoded luma frame, or a failure that stops the run. */
function frame(source, atS, label) {
  const out = join(work, `pictor-overlay-${label}.gray`)
  rmSync(out, { force: true })
  execFileSync(
    'ffmpeg',
    ['-nostdin', '-v', 'error', '-i', source, '-ss', String(atS), '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'gray', out],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  )
  let size = 0
  try {
    size = statSync(out).size
  } catch {
    size = 0
  }
  if (size !== expectedBytes) {
    // The stale-frame failure, made loud. A short read is not a small problem:
    // it is a comparison against whatever was there before.
    throw new Error(
      `no frame at ${atS}s of ${source}: got ${size} bytes, expected ${expectedBytes}`,
    )
  }
  return readFileSync(out)
}

let failures = 0
for (const probe of spec.probes) {
  const a = frame(file, probe.atS, 'export')
  const b = frame(probe.source, probe.sourceAtS, 'source')
  let differing = 0
  for (let i = 0; i < a.length; i += 1) if (Math.abs(a[i] - b[i]) > DIFFERENT) differing += 1

  const wantsOverlay = probe.expect === 'overlay'
  const ok = wantsOverlay ? differing >= MIN_OVERLAY_PIXELS : differing <= MAX_CLEAN_PIXELS
  if (!ok) failures += 1
  console.log(
    `${ok ? 'ok  ' : 'FAIL'} t=${probe.atS}s vs ${probe.source} t=${probe.sourceAtS}s ` +
      `differing=${differing} expected=${probe.expect}`,
  )
}

console.log(`${spec.probes.length - failures}/${spec.probes.length} probes passed`)
process.exit(failures === 0 ? 0 : 1)
