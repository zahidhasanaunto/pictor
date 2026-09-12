// Generates the 12 classic LUT strips as 512×512 PNGs (64³ cube, 8×8 tiles;
// tile = blue slice, x = red, y = green — must match @pictor-sdk/skia lutTexel).
// Zero dependencies: minimal PNG encoder over node:zlib.
import { deflateSync } from 'node:zlib'
import { writeFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const SIZE = 64
const TILES = 8
const STRIP = SIZE * TILES

// ── tiny PNG encoder (8-bit RGB, filter 0) ──────────────────────────────
const CRC_TABLE = new Int32Array(256).map((_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c
})
function crc32(buf) {
  let c = 0xffffffff
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
function chunk(type, data) {
  const out = Buffer.alloc(8 + data.length + 4)
  out.writeUInt32BE(data.length, 0)
  out.write(type, 4, 'ascii')
  data.copy(out, 8)
  out.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, 'ascii'), data])), 8 + data.length)
  return out
}
function encodePng(width, height, rgb) {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 2 // color type RGB
  const stride = width * 3
  const raw = Buffer.alloc((stride + 1) * height)
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0 // filter none
    rgb.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride)
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

// ── color helpers (all in 0..1 float space) ─────────────────────────────
const clamp01 = (v) => Math.min(1, Math.max(0, v))
const lerp = (a, b, t) => a + (b - a) * t
const luma = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b
const gamma = (c, g) => c.map((v) => Math.pow(clamp01(v), g))
const gain = (c, k) => c.map((v) => v * k)
const lift = (c, l) => c.map((v) => v * (1 - l) + l)
const saturate = (c, s) => {
  const l = luma(c)
  return c.map((v) => lerp(l, v, s))
}
const temp = ([r, g, b], t) => [r + 0.08 * t, g + 0.01 * t, b - 0.08 * t]
const tintGM = ([r, g, b], t) => [r + 0.04 * t, g - 0.05 * t, b + 0.04 * t]
const contrast = (c, k) => c.map((v) => (v - 0.5) * k + 0.5)
// shadows/highlights split tone: add `color` scaled by mask
const splitTone = (c, shadowRGB, highRGB) => {
  const l = luma(c)
  const sMask = Math.pow(1 - l, 2)
  const hMask = Math.pow(l, 2)
  return c.map((v, i) => v + shadowRGB[i] * sMask + highRGB[i] * hMask)
}

// ── the 12 classic looks (original names — no trademarked filter names) ──
const LOOKS = {
  aurora: (c) => saturate(splitTone(lift(c, 0.04), [-0.02, 0.02, 0.06], [0.0, 0.01, 0.02]), 1.1),
  fjord: (c) => contrast(saturate(temp(c, -0.5), 0.85), 1.08),
  copper: (c) => splitTone(gamma(temp(c, 0.7), 0.95), [0.04, 0.0, -0.02], [0.06, 0.02, -0.02]),
  meadow: (c) => saturate(splitTone(gamma(c, 0.92), [0.0, 0.03, 0.0], [0.02, 0.02, 0.0]), 1.15),
  dune: (c) => lift(contrast(saturate(temp(c, 0.4), 0.8), 0.95), 0.05),
  tide: (c) => contrast(splitTone(saturate(c, 0.9), [0.0, 0.02, 0.05], [0.01, 0.0, 0.0]), 1.05),
  ember: (c) => contrast(gamma(temp(saturate(c, 1.15), 0.6), 0.9), 1.12),
  frost: (c) => lift(saturate(temp(c, -0.7), 0.75), 0.06),
  moss: (c) => saturate(splitTone(gamma(c, 1.02), [0.01, 0.03, -0.01], [0.0, 0.02, 0.0]), 0.9),
  noir: (c) => contrast(saturate(c, 0.08), 1.25),
  vale: (c) => lift(saturate(splitTone(c, [0.02, 0.0, 0.04], [0.0, 0.02, 0.02]), 0.92), 0.03),
  sol: (c) => gamma(contrast(temp(saturate(c, 1.2), 0.55), 1.1), 0.88),
}

const here = dirname(fileURLToPath(import.meta.url))
const outDir = join(here, '..', 'assets')
mkdirSync(outDir, { recursive: true })

for (const [name, fn] of Object.entries(LOOKS)) {
  const rgb = Buffer.alloc(STRIP * STRIP * 3)
  for (let slice = 0; slice < SIZE; slice++) {
    const tileX = (slice % TILES) * SIZE
    const tileY = Math.floor(slice / TILES) * SIZE
    const b = slice / (SIZE - 1)
    for (let gI = 0; gI < SIZE; gI++) {
      const g = gI / (SIZE - 1)
      for (let rI = 0; rI < SIZE; rI++) {
        const r = rI / (SIZE - 1)
        const [or, og, ob] = fn([r, g, b]).map(clamp01)
        const idx = ((tileY + gI) * STRIP + tileX + rI) * 3
        rgb[idx] = Math.round(or * 255)
        rgb[idx + 1] = Math.round(og * 255)
        rgb[idx + 2] = Math.round(ob * 255)
      }
    }
  }
  writeFileSync(join(outDir, `${name}.png`), encodePng(STRIP, STRIP, rgb))
  console.log(`wrote assets/${name}.png`)
}
