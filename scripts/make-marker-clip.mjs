#!/usr/bin/env node
/*
  A clip that says which frame it is.

  Every frame carries its own index as a band of blocks across the top, encoded
  by `@pictor/video-core`'s `encodeFrameMarker` and read back by its
  `decodeFrameMarker`. One codec, so a mismatch on device is a mismatch in the
  pipeline rather than in two hand-written halves of a test.

  Raw frames go to ffmpeg's stdin rather than to a pile of PNGs: no image
  encoder here, no temporary directory, and nothing to clean up.

  The output is deterministic and generated, never committed. Regenerate with:

    node scripts/make-marker-clip.mjs <out.mp4> [frames] [fps] [width] [height]
*/
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { encodeFrameMarker, frameMarkerRegion, FRAME_MARKER_BLOCKS } = require(
  '../packages/video-core/dist/index.js',
)

const [out = 'marker.mp4', framesArg = '180', fpsArg = '30', wArg = '540', hArg = '960'] =
  process.argv.slice(2)
const frames = Number(framesArg)
const fps = Number(fpsArg)
const width = Number(wArg)
const height = Number(hArg)

const region = frameMarkerRegion(width, height)
const blockW = region.width / FRAME_MARKER_BLOCKS

const ff = spawn(
  'ffmpeg',
  [
    '-y',
    '-f', 'rawvideo',
    '-pix_fmt', 'rgb24',
    '-s', `${width}x${height}`,
    '-r', String(fps),
    '-i', '-',
    '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p',
    // Quality high enough that the band's edges survive 4:2:0, and every frame
    // a keyframe so a seek cannot land on something the decoder must guess.
    '-crf', '14',
    '-g', '1',
    '-preset', 'medium',
    out,
  ],
  { stdio: ['pipe', 'inherit', 'inherit'] },
)

const frame = Buffer.alloc(width * height * 3)
for (let n = 0; n < frames; n += 1) {
  // A background that moves, so two frames differ everywhere and not only in
  // the band — a stale picture is visible to a human watching, too.
  const base = 40 + ((n * 3) % 120)
  frame.fill(base)
  const bar = Math.floor((n / frames) * height)
  for (let y = bar; y < Math.min(height, bar + 6); y += 1) {
    frame.fill(230, y * width * 3, (y + 1) * width * 3)
  }

  const blocks = encodeFrameMarker(n)
  for (let y = region.y; y < region.y + region.height; y += 1) {
    for (let b = 0; b < FRAME_MARKER_BLOCKS; b += 1) {
      const level = blocks[b] ? 255 : 0
      const x0 = region.x + b * blockW
      frame.fill(level, (y * width + x0) * 3, (y * width + x0 + blockW) * 3)
    }
  }

  if (!ff.stdin.write(frame)) {
    await new Promise((resolve) => ff.stdin.once('drain', resolve))
  }
}
ff.stdin.end()
process.exitCode = await new Promise((resolve) => ff.on('close', resolve))
