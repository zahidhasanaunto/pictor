import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { SkCanvas, SkImage } from '@shopify/react-native-skia'
import { applyTransformList, composeVideoFrame } from '../src/composeFrame'
import { decodeTextureMatrix, textureTransformFor } from '../src/textureMatrix'

/**
 * The one composition path, under test in plain Node.
 *
 * These assertions are about the *rules*, not the pixels — a device decides
 * whether the picture is right, and V3.1's parity check is where that happens.
 * What can be settled here is everything a screenshot would not notice: the
 * order the transform is applied in, that the matrix is restored, that an
 * undecoded frame draws nothing, and that the sampling matches what the
 * declarative preview used to pass.
 *
 * The last one deserves its reason. This slice replaced
 * `<Group transform><Image fit="fill"/></Group>` with an imperative draw. RNSkia's
 * `<Image>` passes `FilterMode.Linear` and `MipmapMode.None` when given no
 * `sampling` prop, and the preview gave none — so anything else would have been
 * a silent change to the picture inside a change that claimed to preserve it.
 */

/** Every call made on a canvas, in order. */
type Call = { op: string; args: unknown[] }

function fakeCanvas(): { canvas: SkCanvas; calls: Call[] } {
  const calls: Call[] = []
  let depth = 0
  const record =
    (op: string) =>
    (...args: unknown[]) => {
      calls.push({ op, args })
      return undefined
    }
  const canvas = {
    save: () => {
      depth += 1
      calls.push({ op: 'save', args: [] })
      return depth
    },
    restoreToCount: (count: number) => {
      calls.push({ op: 'restoreToCount', args: [count] })
      depth = count - 1
    },
    restore: record('restore'),
    translate: record('translate'),
    scale: record('scale'),
    rotate: record('rotate'),
    concat: record('concat'),
    drawImageRectOptions: record('drawImageRectOptions'),
    drawImageRect: record('drawImageRect'),
    drawColor: record('drawColor'),
  } as unknown as SkCanvas
  return { canvas, calls }
}

const fakeImage = (width = 1920, height = 1080): SkImage =>
  ({ width: () => width, height: () => height }) as unknown as SkImage

const request = (over: Partial<Parameters<typeof composeVideoFrame>[1]> = {}) => ({
  timeUs: 0,
  width: 277,
  height: 492,
  source: { image: fakeImage(), transform: [{ scaleX: 1 }] },
  ...over,
})

describe('a frame is drawn only when there is one', () => {
  it('draws nothing before anything is decoded', () => {
    const { canvas, calls } = fakeCanvas()
    composeVideoFrame(canvas, request({ source: { image: null, transform: [{ scaleX: 1 }] } }))
    expect(calls).toEqual([])
  })

  it('draws nothing when the transform decoded to nothing usable', () => {
    // `textureTransformFor` returns [] for a degenerate matrix, and drawing the
    // identity instead would stretch the previous frame across the output.
    const { canvas, calls } = fakeCanvas()
    composeVideoFrame(canvas, request({ source: { image: fakeImage(), transform: [] } }))
    expect(calls).toEqual([])
  })

  it('draws nothing into a zero-sized output', () => {
    const { canvas, calls } = fakeCanvas()
    composeVideoFrame(canvas, request({ width: 0 }))
    expect(calls).toEqual([])
    composeVideoFrame(canvas, request({ height: 0 }))
    expect(calls).toEqual([])
  })
})

describe('the draw itself', () => {
  it('samples exactly as the declarative preview did', () => {
    const { canvas, calls } = fakeCanvas()
    composeVideoFrame(canvas, request())
    const draw = calls.find((c) => c.op === 'drawImageRectOptions')!
    expect(draw).toBeDefined()
    // FilterMode.Linear, MipmapMode.None — RNSkia's <Image> defaults.
    expect(draw.args[3]).toBe(1)
    expect(draw.args[4]).toBe(0)
  })

  it('never falls back to the non-options draw', () => {
    // `drawImageRect` takes a required paint and a different sampling default;
    // reaching for it would change the picture.
    const { canvas, calls } = fakeCanvas()
    composeVideoFrame(canvas, request())
    expect(calls.some((c) => c.op === 'drawImageRect')).toBe(false)
  })

  it('takes the whole source and fills the whole output', () => {
    // `fit="fill"`: the crop lives in the transform, not in the source rect, so
    // rotation and crop compose as one matrix rather than two roundings.
    const { canvas, calls } = fakeCanvas()
    composeVideoFrame(canvas, request())
    const draw = calls.find((c) => c.op === 'drawImageRectOptions')!
    expect(draw.args[1]).toEqual({ x: 0, y: 0, width: 1920, height: 1080 })
    expect(draw.args[2]).toEqual({ x: 0, y: 0, width: 277, height: 492 })
  })

  it('passes null rather than an invented paint when none is given', () => {
    const { canvas, calls } = fakeCanvas()
    composeVideoFrame(canvas, request())
    expect(calls.find((c) => c.op === 'drawImageRectOptions')!.args[5]).toBeNull()
  })
})

describe('the canvas is left as it was found', () => {
  it('saves before the transform and restores after the draw', () => {
    const { canvas, calls } = fakeCanvas()
    composeVideoFrame(canvas, request())
    const ops = calls.map((c) => c.op)
    expect(ops[0]).toBe('save')
    expect(ops[ops.length - 1]).toBe('restoreToCount')
    expect(ops.indexOf('drawImageRectOptions')).toBeLessThan(ops.indexOf('restoreToCount'))
  })

  it('restores to the count it was given, not by a bare restore', () => {
    // A caller may be compositing this into a deeper stack; `restore()` unwinds
    // one level of whatever is current, `restoreToCount` unwinds exactly ours.
    const { canvas, calls } = fakeCanvas()
    composeVideoFrame(canvas, request())
    expect(calls.some((c) => c.op === 'restore')).toBe(false)
    const saved = calls.find((c) => c.op === 'restoreToCount')!
    expect(saved.args[0]).toBe(1)
  })
})

describe('the transform list is applied in array order', () => {
  it('replays translate, rotate and scale in the order given', () => {
    // Canvas transform calls post-concatenate, so applying T then R then S
    // yields CTM·T·R·S — the product RNSkia's `processTransform` would concat in
    // one call. The order is the whole equivalence.
    const { canvas, calls } = fakeCanvas()
    applyTransformList(canvas, [
      { translateX: 10 },
      { translateY: 20 },
      { rotate: Math.PI / 2 },
      { scaleX: 2 },
      { scaleY: 3 },
    ])
    expect(calls).toEqual([
      { op: 'translate', args: [10, 0] },
      { op: 'translate', args: [0, 20] },
      { op: 'rotate', args: [90, 0, 0] },
      { op: 'scale', args: [2, 1] },
      { op: 'scale', args: [1, 3] },
    ])
  })

  it('converts radians to degrees, because the canvas takes degrees', () => {
    // The list carries radians; `SkCanvas.rotate` takes degrees. Passing radians
    // straight through is a 57× error that still produces a picture.
    const { canvas, calls } = fakeCanvas()
    applyTransformList(canvas, [{ rotate: Math.PI }])
    expect(calls[0]!.args[0]).toBeCloseTo(180, 9)
  })

  it('rotates about the origin, not about a centre', () => {
    // The transform list's translations already place the origin; a pivot here
    // would apply the placement twice.
    const { canvas, calls } = fakeCanvas()
    applyTransformList(canvas, [{ rotate: 1 }])
    expect(calls[0]!.args.slice(1)).toEqual([0, 0])
  })

  it('never collapses a one-axis scale into both axes', () => {
    // `{ scaleX: 2 }` means x only. `canvas.scale(2)` with a defaulted second
    // argument would scale y too and quietly change the aspect.
    const { canvas, calls } = fakeCanvas()
    applyTransformList(canvas, [{ scaleX: 2 }])
    expect(calls[0]).toEqual({ op: 'scale', args: [2, 1] })
  })

  it('applies a real decoded matrix without reinterpreting it', () => {
    // The measured 90° matrix from a Pixel 7 h264 decoder, end to end.
    const matrix = [
      0, 0.99, 0, 0,
      1.0, 0, 0, 0,
      0, 0, 1, 0,
      0, 0, 0, 1,
    ]
    const mapping = decodeTextureMatrix(matrix)!
    expect(mapping.quarterTurns).toBe(1)
    const list = textureTransformFor(mapping, 277, 492)
    const { canvas, calls } = fakeCanvas()
    applyTransformList(canvas, list)
    expect(calls.map((c) => c.op)).toEqual([
      'translate',
      'translate',
      'rotate',
      'scale',
      'scale',
    ])
  })
})

describe('the signature is the point of the slice', () => {
  const source = readFileSync(join(__dirname, '..', 'src', 'composeFrame.ts'), 'utf8')
  const code = source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1')

  it('takes no mode parameter, and must never grow one', () => {
    // A mode flag is a branch that changes pixels. The value of one composition
    // function is that there is nothing to diverge; a flag reintroduces the
    // divergence and hides it inside the function meant to prevent it.
    expect(code).not.toMatch(/'preview'\s*\|\s*'export'/)
    expect(code).not.toMatch(/\bmode\b\s*[?:]/)
  })

  it('takes no platform surface', () => {
    // An Android `Surface` here would make the composition Android-only.
    expect(code).not.toMatch(/\bSurface\b/)
  })

  it('imports no runtime value from Skia, so it stays testable in Node', () => {
    const imports = code.match(/^import .*$/gm) ?? []
    const skia = imports.filter((line) => line.includes('react-native-skia'))
    expect(skia).toHaveLength(1)
    expect(skia[0]).toMatch(/^import type /)
  })

  it('carries the timeline instant, for V3.2 to consume', () => {
    expect(code).toMatch(/timeUs: number/)
  })
})

describe('the recording is cached, and the cache rules are written down', () => {
  const source = readFileSync(join(__dirname, '..', 'src', 'useComposedFrame.ts'), 'utf8')
  const code = source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1')

  /** The frame callback's body — everything that runs once per display tick. */
  const perTick = /useFrameCallback\(\(\) => \{[\s\S]*?\n {2}\}, true\)/.exec(code)![0]

  it('creates the recorder once rather than per frame', () => {
    // `SkPictureRecorder` is built for repeated begin/finish cycles. One per
    // display frame is a host object and an SkPictureRecorder thrown away 90
    // times a second for nothing.
    expect(perTick).toMatch(
      /if \(recorder\.value === null\) recorder\.value = Skia\.PictureRecorder\(\)/,
    )
    // Exactly one construction on the hot path, and it is the guarded one.
    expect(perTick.match(/Skia\.PictureRecorder\(\)/g)).toHaveLength(1)
  })

  it('seeds the picture outside the frame callback, once', () => {
    // A null picture reaching `<Picture>` crashes RNSkia's prop reader, so the
    // value is never null — but the seed must not be on the per-tick path.
    expect(code).toMatch(/const seed = useMemo\(/)
    expect(perTick).not.toContain('useMemo')
  })

  it('keys the cache on the latched timestamp, not on the display tick', () => {
    // The timestamp changes exactly when a new frame has been latched, which is
    // exactly when the inner SkImage has been replaced and the picture is stale.
    expect(code).toMatch(/stamp === forStamp\.value/)
  })

  it('keys on the surface generation, so a retired texture cannot be replayed', () => {
    // Without this, a generation change with no new frame latched would replay a
    // picture whose image wraps a destroyed texture.
    expect(code).toMatch(/generation === forGeneration\.value/)
  })

  it('keys on the output size, which a rotation changes without the timestamp', () => {
    expect(code).toMatch(/width === forWidth\.value/)
    expect(code).toMatch(/height === forHeight\.value/)
  })

  it('schedules no redraw on a tick that changed nothing', () => {
    // Measured, not assumed: forcing a notification per display frame via
    // `modify` took scrub p99 from 11-13 ms to 21-26 ms and missed vsync from 0
    // to 4-10, because the UI-runtime `_value` setter calls setDirty ->
    // setBlocking. The picture and the texture are both unchanged on these
    // ticks, so repainting would produce identical pixels.
    expect(perTick).not.toMatch(/\.modify\(/)
    expect(perTick).toMatch(/reuses\.value \+= 1\n\s+return/)
  })

  it('does not re-record an empty preview on every tick', () => {
    // A stamp no frame has, so the empty picture is recorded once and reused.
    expect(code).toMatch(/const stamp = drawable \? timestampUs\.value : -1/)
  })

  it('still routes every recording through the one composition function', () => {
    expect(code).toMatch(/composeVideoFrame\(canvas, \{/)
    // No second drawing path may appear in the hook.
    expect(code).not.toMatch(/drawImageRect|drawColor|\.translate\(|\.rotate\(/)
  })
})
