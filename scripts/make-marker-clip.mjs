#!/usr/bin/env node
/*
  A clip that says which frame it is.

  Every frame carries its own index as a band of blocks across the top, encoded
  by `@pictor-sdk/video-core`'s `encodeFrameMarker` and read back by its
  `decodeFrameMarker`. One codec, so a mismatch on device is a mismatch in the
  pipeline rather than in two hand-written halves of a test.

  Raw frames go to ffmpeg's stdin rather than to a pile of PNGs: no image
  encoder here, no temporary directory, and nothing to clean up.

  The output is deterministic and generated, never committed. Regenerate with:

    node scripts/make-marker-clip.mjs <out.mp4> [frames] [fps] [width] [height]
                                      [startIndex] [audioHz]

  `startIndex` offsets the indices the frames carry, so two clips can be told
  apart frame by frame rather than only by length: a clip starting at 128 and a
  clip starting at 0 share no index, and a decoded frame therefore names which
  clip it came from. `audioHz` adds a sine tone, so the same question can be
  asked of the audio. Both default to the previous behaviour — indices from 0,
  and no audio track at all.
*/
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const {
  encodeFrameMarker,
  frameMarkerRegion,
  markerFrameContent,
  FRAME_MARKER_BLOCKS,
  MARKER_FRAME,
} = require('../packages/video-core/dist/index.js')

const [
  out = 'marker.mp4',
  framesArg = '180',
  fpsArg = '30',
  wArg = '540',
  hArg = '960',
  startArg = '0',
  audioArg = '0',
] = process.argv.slice(2)
const frames = Number(framesArg)
const startIndex = Number(startArg)
const audioHz = Number(audioArg)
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
    ...(audioHz > 0
      ? ['-f', 'lavfi', '-i', `sine=frequency=${audioHz}:duration=${frames / fps}`]
      : []),
    '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p',
    // Quality high enough that the band's edges survive 4:2:0, and every frame
    // a keyframe so a seek cannot land on something the decoder must guess.
    '-crf', '14',
    '-g', '1',
    '-preset', 'medium',
    ...(audioHz > 0 ? ['-c:a', 'aac', '-b:a', '96k', '-shortest'] : []),
    out,
  ],
  { stdio: ['pipe', 'inherit', 'inherit'] },
)

const frame = Buffer.alloc(width * height * 3)
for (let n = 0; n < frames; n += 1) {
  /*
    Content that is a known function of the index, from the same definition the
    decoder reads. A background that moves so two frames differ everywhere and
    not only in the band, and a bar that walks down the frame so a flipped or
    mis-scaled picture is visible as geometry rather than as colour.
  */
  const content = markerFrameContent(startIndex + n, frames)
  frame.fill(content.background)
  const barY0 = Math.floor(content.barTop * height)
  // Thickness from the top row, not from the normalised bottom: rounding the
  // two ends independently makes the bar one row thicker on some frames, and a
  // parity check that measures its position should not have to model that.
  const barY1 = barY0 + Math.max(1, Math.round(MARKER_FRAME.barThickness * height))
  for (let y = barY0; y < Math.min(height, barY1); y += 1) {
    frame.fill(MARKER_FRAME.barLevel, y * width * 3, (y + 1) * width * 3)
  }

  const blocks = encodeFrameMarker(startIndex + n)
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
