import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { SkCanvas, SkImage } from '@shopify/react-native-skia'
import {
  createVideoProject,
  VIDEO_IDENTITY,
  type VideoClip,
  type VideoProject,
  type VideoTransform,
} from '@pictor/video-core'
import { applyTransformList, composeVideoFrame, isIdentityTransform } from '../src/composeFrame'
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

/** A clip of `durationUs`, optionally transformed, speeded or trimmed. */
function clip(
  id: string,
  durationUs: number,
  over: Partial<Pick<VideoClip, 'speed' | 'sourceIn' | 'sourceOut' | 'transform' | 'kind'>> = {},
): VideoClip {
  return {
    id,
    kind: 'video',
    source: `file:///${id}.mp4`,
    metadata: { duration: durationUs, size: { width: 1920, height: 1080 } },
    sourceIn: 0,
    sourceOut: durationUs,
    speed: 1,
    transform: { ...VIDEO_IDENTITY },
    opacity: 1,
    ...over,
  }
}

function projectOf(...clips: VideoClip[]): VideoProject {
  return { ...createVideoProject(), clips }
}

/** Two 10 s clips, so there is a seam at exactly 10_000_000. */
const twoClips = () => projectOf(clip('a', 10_000_000), clip('b', 10_000_000))

const request = (over: Partial<Parameters<typeof composeVideoFrame>[1]> = {}) => ({
  project: twoClips(),
  timeUs: 0,
  width: 277,
  height: 492,
  source: { image: fakeImage(), transform: [{ scaleX: 1 }], windowIndex: 0 },
  ...over,
})

describe('a frame is drawn only when there is one', () => {
  it('draws nothing before anything is decoded', () => {
    const { canvas, calls } = fakeCanvas()
    composeVideoFrame(canvas, request({ source: { image: null, transform: [{ scaleX: 1 }], windowIndex: 0 } }))
    expect(calls).toEqual([])
  })

  it('draws nothing when the transform decoded to nothing usable', () => {
    // `textureTransformFor` returns [] for a degenerate matrix, and drawing the
    // identity instead would stretch the previous frame across the output.
    const { canvas, calls } = fakeCanvas()
    composeVideoFrame(canvas, request({ source: { image: fakeImage(), transform: [], windowIndex: 0 } }))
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

// ─────────────────────────────────────────────────────────────
// timeUs is authoritative
// ─────────────────────────────────────────────────────────────

/** The matrix ops a request produced, without the draw. */
const opsFor = (over: Partial<Parameters<typeof composeVideoFrame>[1]> = {}) => {
  const { canvas, calls } = fakeCanvas()
  const outcome = composeVideoFrame(canvas, request(over))
  return { outcome, calls, ops: calls.map((c) => c.op) }
}

const moved: VideoTransform = { x: 0.25, y: 0.75, scale: 2, rotation: 0 }

describe('the clip is chosen by activeAt, not by the caller', () => {
  it('applies the first clip before the seam and the second after it', () => {
    // The whole point: the same source frame composes differently depending on
    // `timeUs`, because the transform comes from whichever clip activeAt picks.
    const project = projectOf(
      clip('a', 10_000_000, { transform: moved }),
      clip('b', 10_000_000),
    )
    const before = opsFor({ project, timeUs: 9_999_999, source: { image: fakeImage(), transform: [{ scaleX: 1 }], windowIndex: 0 } })
    const after = opsFor({ project, timeUs: 10_000_000, source: { image: fakeImage(), transform: [{ scaleX: 1 }], windowIndex: 1 } })
    // Clip a is transformed, clip b is not.
    expect(before.ops).toContain('rotate')
    expect(after.ops).not.toContain('rotate')
    expect(before.outcome).toBe('drawn')
    expect(after.outcome).toBe('drawn')
  })

  it('draws nothing when the project has no clips', () => {
    expect(opsFor({ project: projectOf(), timeUs: 0 }).outcome).toBe('empty')
  })

  it('resolves past the end to the final clip, because clipAt clamps', () => {
    // Written down because the first version of this test assumed a time beyond
    // the timeline resolved to nothing. It does not: `clipAt` clamps to the
    // total duration so that seeking to the end shows the last frame rather
    // than a blank. A frame from window 0 arriving there is therefore a genuine
    // mismatch, not an empty scene.
    expect(opsFor({ timeUs: 30_000_000 }).outcome).toBe('mismatch')
    expect(
      opsFor({
        timeUs: 30_000_000,
        source: { image: fakeImage(), transform: [{ scaleX: 1 }], windowIndex: 1 },
      }).outcome,
    ).toBe('drawn')
  })

  it('follows the trim, so a trimmed clip moves the seam', () => {
    // b now starts at 4 s rather than 10 s.
    const project = projectOf(
      clip('a', 10_000_000, { sourceIn: 2_000_000, sourceOut: 6_000_000, transform: moved }),
      clip('b', 10_000_000),
    )
    expect(opsFor({ project, timeUs: 3_999_999, source: { image: fakeImage(), transform: [{ scaleX: 1 }], windowIndex: 0 } }).ops).toContain('rotate')
    expect(opsFor({ project, timeUs: 4_000_000, source: { image: fakeImage(), transform: [{ scaleX: 1 }], windowIndex: 1 } }).ops).not.toContain('rotate')
  })

  it('follows speed, so a 2x clip moves the seam to half its window', () => {
    const project = projectOf(
      clip('a', 10_000_000, { speed: 2, transform: moved }),
      clip('b', 10_000_000),
    )
    expect(opsFor({ project, timeUs: 4_999_999, source: { image: fakeImage(), transform: [{ scaleX: 1 }], windowIndex: 0 } }).ops).toContain('rotate')
    expect(opsFor({ project, timeUs: 5_000_000, source: { image: fakeImage(), transform: [{ scaleX: 1 }], windowIndex: 1 } }).ops).not.toContain('rotate')
  })
})

describe('a frame from the wrong window is refused, not drawn', () => {
  const withFrameFrom = (windowIndex: number, timeUs: number) =>
    composeVideoFrame(fakeCanvas().canvas, {
      ...request({ timeUs }),
      source: { image: fakeImage(), transform: [{ scaleX: 1 }], windowIndex },
    })

  it('refuses the previous window one microsecond after the seam', () => {
    // The stale-frame case, exactly: the playhead has crossed into clip b and a
    // frame from clip a's window arrives.
    expect(withFrameFrom(0, 10_000_001)).toBe('mismatch')
  })

  it('accepts the previous window one microsecond before the seam', () => {
    expect(withFrameFrom(0, 9_999_999)).toBe('drawn')
  })

  it('accepts the next window exactly at the seam', () => {
    expect(withFrameFrom(1, 10_000_000)).toBe('drawn')
  })

  it('refuses the next window one microsecond before the seam', () => {
    expect(withFrameFrom(1, 9_999_999)).toBe('mismatch')
  })

  it('draws nothing at all when it refuses', () => {
    const { canvas, calls } = fakeCanvas()
    composeVideoFrame(canvas, {
      ...request({ timeUs: 10_000_001 }),
      source: { image: fakeImage(), transform: [{ scaleX: 1 }], windowIndex: 0 },
    })
    expect(calls).toEqual([])
  })

  it('refuses a window index no playlist has', () => {
    expect(withFrameFrom(7, 0)).toBe('mismatch')
  })

  it('draws unverified when the decoder cannot say which window', () => {
    // An adapter without the signal keeps working, and says so.
    expect(withFrameFrom(-1, 0)).toBe('unverified')
  })

  it('counts windows among playable clips, not among all clips', () => {
    // A photo produces no window, so the clip after it is window 0, not 1.
    // Indexing project.clips here would silently pick the wrong clip.
    const project = projectOf(clip('p', 3_000_000, { kind: 'photo' }), clip('b', 10_000_000))
    const at = (windowIndex: number) =>
      composeVideoFrame(fakeCanvas().canvas, {
        ...request({ project, timeUs: 4_000_000 }),
        source: { image: fakeImage(), transform: [{ scaleX: 1 }], windowIndex },
      })
    expect(at(0)).toBe('drawn')
    expect(at(1)).toBe('mismatch')
  })
})

// ─────────────────────────────────────────────────────────────
// the user transform
// ─────────────────────────────────────────────────────────────

const transformed = (t: Partial<VideoTransform>, over: Record<string, unknown> = {}) =>
  opsFor({
    project: projectOf(clip('a', 10_000_000, { transform: { ...VIDEO_IDENTITY, ...t } })),
    ...over,
  })

describe('the identity transform is a genuine no-op', () => {
  it('emits no matrix ops of its own', () => {
    // Not "close to identity" — none at all, so the pixel floor is structural.
    const { calls } = transformed({})
    expect(calls.map((c) => c.op)).toEqual(['save', 'scale', 'drawImageRectOptions', 'restoreToCount'])
    // The one `scale` is the source orientation list, not the user transform.
    expect(calls[1]!.args).toEqual([1, 1])
  })

  it('recognises exactly the identity the model ships', () => {
    expect(isIdentityTransform(VIDEO_IDENTITY)).toBe(true)
    expect(isIdentityTransform({ ...VIDEO_IDENTITY, flipX: false, flipY: false })).toBe(true)
  })

  it('is not fooled by a transform that only looks like the identity', () => {
    for (const t of [
      { x: 0.5000001 },
      { y: 0.4999999 },
      { scale: 1.0000001 },
      { rotation: 1e-9 },
      { flipX: true },
      { flipY: true },
    ] as Partial<VideoTransform>[]) {
      expect(isIdentityTransform({ ...VIDEO_IDENTITY, ...t }), JSON.stringify(t)).toBe(false)
    }
  })
})

describe('position, scale, rotation and flips', () => {
  it('places the centre from normalized coordinates', () => {
    const { calls } = transformed({ x: 0.25, y: 0.75 })
    expect(calls[1]).toEqual({ op: 'translate', args: [277 * 0.25, 492 * 0.75] })
  })

  it('centres on the canvas at 0.5, 0.5 even when scaled', () => {
    const { calls } = transformed({ scale: 2 })
    expect(calls[1]).toEqual({ op: 'translate', args: [138.5, 246] })
  })

  it('converts rotation from radians to degrees about the origin', () => {
    const { calls } = transformed({ rotation: Math.PI / 2 })
    const rotate = calls.find((c) => c.op === 'rotate')!
    expect(rotate.args[0]).toBeCloseTo(90, 9)
    expect(rotate.args.slice(1)).toEqual([0, 0])
  })

  it('mirrors horizontally for flipX and vertically for flipY', () => {
    const scaleOf = (t: Partial<VideoTransform>) => {
      const { calls } = transformed(t)
      // calls[3] is the user scale: save, translate, rotate, scale, ...
      return calls[3]!.args
    }
    expect(scaleOf({ flipX: true })).toEqual([-1, 1])
    expect(scaleOf({ flipY: true })).toEqual([1, -1])
    expect(scaleOf({ flipX: true, flipY: true })).toEqual([-1, -1])
  })

  it('carries the scale through both flips rather than losing its magnitude', () => {
    const { calls } = transformed({ scale: 3, flipX: true })
    expect(calls[3]!.args).toEqual([-3, 3])
  })

  it('offsets by half the output so the image centres on the placement', () => {
    const { calls } = transformed({ scale: 2 })
    expect(calls[4]).toEqual({ op: 'translate', args: [-138.5, -246] })
  })
})

describe('the transform order is a decision, and is fixed here', () => {
  it('applies the user transform outside the source orientation', () => {
    // Source orientation is a property of how the decoder stored the pixels and
    // must be undone before anything else looks at the picture. Reversing these
    // is invisible on an unrotated source and wrong on every rotated one.
    const { calls } = opsFor({
      project: projectOf(clip('a', 10_000_000, { transform: { ...VIDEO_IDENTITY, rotation: 0.3 } })),
      source: { image: fakeImage(), transform: [{ rotate: 1.5 }], windowIndex: 0 },
    })
    const rotations = calls.filter((c) => c.op === 'rotate').map((c) => c.args[0] as number)
    expect(rotations).toHaveLength(2)
    // User rotation first in call order = outermost in the matrix product.
    expect(rotations[0]).toBeCloseTo(0.3 * (180 / Math.PI), 6)
    expect(rotations[1]).toBeCloseTo(1.5 * (180 / Math.PI), 6)
  })

  it('rotates after flipping, not before', () => {
    // Flip-then-rotate and rotate-then-flip differ at every angle that is not a
    // multiple of 180 degrees. Call order is translate, rotate, scale — so the
    // scale (which carries the flip) is applied to the point first.
    const { ops } = transformed({ rotation: 0.5, flipX: true })
    expect(ops.slice(0, 5)).toEqual(['save', 'translate', 'rotate', 'scale', 'translate'])
  })

  it('keeps the whole user transform inside one save/restore', () => {
    const { ops } = transformed({ scale: 2, rotation: 1, flipY: true })
    expect(ops[0]).toBe('save')
    expect(ops[ops.length - 1]).toBe('restoreToCount')
    expect(ops.filter((o) => o === 'save')).toHaveLength(1)
  })
})

describe('non-square sources and outputs', () => {
  it('takes the source rect from the image, whatever its shape', () => {
    for (const [w, h] of [[1920, 1080], [1080, 1920], [640, 640], [4096, 1716]]) {
      const { canvas, calls } = fakeCanvas()
      composeVideoFrame(canvas, {
        ...request(),
        source: { image: fakeImage(w, h), transform: [{ scaleX: 1 }], windowIndex: 0 },
      })
      const draw = calls.find((c) => c.op === 'drawImageRectOptions')!
      expect(draw.args[1]).toEqual({ x: 0, y: 0, width: w, height: h })
    }
  })

  it('places the centre from the output extent, not the source extent', () => {
    // A portrait output and a landscape source must still centre on the output.
    const { calls } = opsFor({
      width: 400,
      height: 300,
      project: projectOf(clip('a', 10_000_000, { transform: { ...VIDEO_IDENTITY, scale: 2 } })),
      source: { image: fakeImage(1080, 1920), transform: [{ scaleX: 1 }], windowIndex: 0 },
    })
    expect(calls[1]).toEqual({ op: 'translate', args: [200, 150] })
    expect(calls[4]).toEqual({ op: 'translate', args: [-200, -150] })
  })
})

describe('overlays are not in this slice', () => {
  it('never reads overlays', () => {
    const code = readFileSync(join(__dirname, '..', 'src', 'composeFrame.ts'), 'utf8')
    expect(code).not.toMatch(/\.overlays/)
  })

  it('draws exactly one image and nothing else', () => {
    const { calls } = transformed({ scale: 2 })
    expect(calls.filter((c) => c.op.startsWith('draw'))).toHaveLength(1)
  })
})

// ─────────────────────────────────────────────────────────────
// clip opacity
// ─────────────────────────────────────────────────────────────

/** A paint that records what was done to it, and refuses to be surprised. */
interface FakePaint {
  alpha: number
  copies: number
  setCalls: number[]
  getAlphaf: () => number
  setAlphaf: (a: number) => void
  copy: () => FakePaint
  parent: FakePaint | null
}

function fakePaint(alpha = 1): FakePaint {
  const self: FakePaint = {
    alpha,
    copies: 0,
    setCalls: [] as number[],
    getAlphaf: () => self.alpha,
    setAlphaf: (a: number) => {
      self.alpha = a
      self.setCalls.push(a)
    },
    copy: () => {
      self.copies += 1
      const child = fakePaint(self.alpha)
      child.parent = self
      return child
    },
    parent: null,
  }
  return self
}

const BACKGROUND = 0xff101014 as unknown as Parameters<typeof composeVideoFrame>[1]['background']

/** Compose one clip at `opacity`, with a caller paint unless told otherwise. */
function atOpacity(
  opacity: number,
  over: Partial<Parameters<typeof composeVideoFrame>[1]> = {},
) {
  const paint = fakePaint(1)
  const { canvas, calls } = fakeCanvas()
  const outcome = composeVideoFrame(canvas, {
    ...request({
      project: projectOf({ ...clip('a', 10_000_000), opacity }),
      ...over,
    }),
    paint: paint as never,
    background: BACKGROUND,
    ...over,
  })
  const draw = calls.find((c) => c.op === 'drawImageRectOptions')
  return { outcome, calls, ops: calls.map((c) => c.op), draw, paint }
}

describe('opacity comes from the clip activeAt selected', () => {
  it('reads it from the resolved clip, not from the request', () => {
    // Same request, different clip opacity: the only input that changed is the
    // project, and it is the project the composition resolves from.
    const full = atOpacity(1)
    // At full opacity the caller's paint goes through untouched — passing null
    // instead would silently drop whatever else the caller had set on it.
    expect(full.draw!.args[5]).toBe(full.paint)
    expect((atOpacity(0.5).draw!.args[5] as FakePaint).alpha).toBeCloseTo(0.5, 9)
  })

  it('applies the opacity of whichever clip the seam resolves to', () => {
    const project = projectOf(
      { ...clip('a', 10_000_000), opacity: 1 },
      { ...clip('b', 10_000_000), opacity: 0.25 },
    )
    const at = (timeUs: number, windowIndex: number) => {
      const paint = fakePaint(1)
      const { canvas, calls } = fakeCanvas()
      composeVideoFrame(canvas, {
        ...request({ project, timeUs }),
        source: { image: fakeImage(), transform: [{ scaleX: 1 }], windowIndex },
        paint: paint as never,
        background: BACKGROUND,
      })
      return calls.find((c) => c.op === 'drawImageRectOptions')!.args[5]
    }
    // One microsecond either side of the seam picks a different clip, and with
    // it a different opacity.
    expect((at(9_999_999, 0) as FakePaint).alpha).toBe(1)
    expect((at(10_000_000, 1) as FakePaint).alpha).toBeCloseTo(0.25, 9)
    expect((at(10_000_001, 1) as FakePaint).alpha).toBeCloseTo(0.25, 9)
  })
})

describe('the alpha ladder', () => {
  for (const opacity of [0, 0.25, 0.5, 0.75, 1]) {
    it(`draws ${opacity} as ${opacity} of the source`, () => {
      const { outcome, draw } = atOpacity(opacity)
      expect(outcome).toBe('drawn')
      if (opacity === 0) {
        expect(draw, 'no source pixels at zero').toBeUndefined()
        return
      }
      const paint = draw!.args[5]
      if (opacity === 1) {
        expect((paint as FakePaint).alpha, 'unchanged at full').toBe(1)
      } else {
        expect((paint as FakePaint).alpha).toBeCloseTo(opacity, 9)
      }
    })
  }

  it('multiplies into a caller alpha rather than replacing it', () => {
    // A caller fading the whole composition and a clip at half opacity compound.
    const paint = fakePaint(0.5)
    const { canvas, calls } = fakeCanvas()
    composeVideoFrame(canvas, {
      ...request({ project: projectOf({ ...clip('a', 10_000_000), opacity: 0.5 }) }),
      paint: paint as never,
      background: BACKGROUND,
    })
    const used = calls.find((c) => c.op === 'drawImageRectOptions')!.args[5]
    expect((used as FakePaint).alpha).toBeCloseTo(0.25, 9)
  })

  it('never mutates the caller paint', () => {
    // The caller may reuse one paint for every frame and for other drawing.
    const paint = fakePaint(0.8)
    const { canvas } = fakeCanvas()
    composeVideoFrame(canvas, {
      ...request({ project: projectOf({ ...clip('a', 10_000_000), opacity: 0.3 }) }),
      paint: paint as never,
      background: BACKGROUND,
    })
    expect(paint.alpha).toBe(0.8)
    expect(paint.setCalls).toEqual([])
    expect(paint.copies).toBe(1)
  })

  it('clamps a nonsensical opacity rather than trusting it', () => {
    for (const [stored, expected] of [
      [-1, 0],
      [2, 1],
      [Number.NaN, 1],
    ] as const) {
      const { draw, paint } = atOpacity(stored as number)
      if (expected === 0) expect(draw).toBeUndefined()
      else expect(draw!.args[5]).toBe(paint)
    }
  })
})

describe('full opacity stays byte-for-byte what it was', () => {
  it('passes null when the caller gave no paint', () => {
    const { canvas, calls } = fakeCanvas()
    composeVideoFrame(canvas, request({ project: projectOf(clip('a', 10_000_000)) }))
    expect(calls.find((c) => c.op === 'drawImageRectOptions')!.args[5]).toBeNull()
  })

  it('paints no background under a full-opacity identity clip', () => {
    // The guard: an opaque clip under the identity transform covers the output
    // exactly, so the fill would be invisible and is skipped.
    const { canvas, calls } = fakeCanvas()
    composeVideoFrame(canvas, {
      ...request({ project: projectOf(clip('a', 10_000_000)) }),
      background: BACKGROUND,
    })
    expect(calls.some((c) => c.op === 'drawColor')).toBe(false)
  })

  it('emits exactly the ops it emitted before opacity existed', () => {
    const { canvas, calls } = fakeCanvas()
    composeVideoFrame(canvas, {
      ...request({ project: projectOf(clip('a', 10_000_000)) }),
      background: BACKGROUND,
    })
    expect(calls.map((c) => c.op)).toEqual([
      'save',
      'scale',
      'drawImageRectOptions',
      'restoreToCount',
    ])
  })
})

describe('zero opacity reveals the stage, not the last frame', () => {
  it('paints the background and draws no source', () => {
    const { ops, draw } = atOpacity(0)
    expect(ops).toContain('drawColor')
    expect(draw).toBeUndefined()
  })

  it('paints the background before it would have drawn the source', () => {
    const { ops } = atOpacity(0.5)
    expect(ops.indexOf('drawColor')).toBeLessThan(ops.indexOf('drawImageRectOptions'))
  })

  it('paints the background whenever the source might not cover', () => {
    for (const opacity of [0, 0.25, 0.5, 0.75]) {
      expect(atOpacity(opacity).ops, `at ${opacity}`).toContain('drawColor')
    }
  })

  it('paints the background under a transformed clip even at full opacity', () => {
    // A scaled or rotated clip leaves canvas showing, and what shows must be
    // the stage rather than whatever was drawn last.
    const { canvas, calls } = fakeCanvas()
    composeVideoFrame(canvas, {
      ...request({
        project: projectOf({
          ...clip('a', 10_000_000),
          transform: { ...VIDEO_IDENTITY, scale: 0.5 },
        }),
      }),
      background: BACKGROUND,
    })
    expect(calls.some((c) => c.op === 'drawColor')).toBe(true)
  })

  it('draws nothing at all when no background was defined', () => {
    // Without a stage colour there is nothing honest to reveal, so the caller
    // gets an empty picture rather than an invented one.
    const { canvas, calls } = fakeCanvas()
    composeVideoFrame(canvas, {
      ...request({ project: projectOf({ ...clip('a', 10_000_000), opacity: 0 }) }),
      paint: fakePaint(1) as never,
    })
    expect(calls.some((c) => c.op === 'drawColor')).toBe(false)
    expect(calls.some((c) => c.op === 'drawImageRectOptions')).toBe(false)
  })
})

describe('partial opacity with nothing to paint it with', () => {
  it('refuses rather than drawing the clip opaque', () => {
    const { canvas, calls } = fakeCanvas()
    const outcome = composeVideoFrame(canvas, {
      ...request({ project: projectOf({ ...clip('a', 10_000_000), opacity: 0.5 }) }),
      background: BACKGROUND,
    })
    expect(outcome).toBe('unpaintable')
    expect(calls.some((c) => c.op === 'drawImageRectOptions')).toBe(false)
  })

  it('uses the injected factory when there is no caller paint', () => {
    let made = 0
    const { canvas, calls } = fakeCanvas()
    const outcome = composeVideoFrame(canvas, {
      ...request({ project: projectOf({ ...clip('a', 10_000_000), opacity: 0.5 }) }),
      background: BACKGROUND,
      makePaint: () => {
        made += 1
        return fakePaint(1) as never
      },
    })
    expect(outcome).toBe('drawn')
    expect(made).toBe(1)
    expect((calls.find((c) => c.op === 'drawImageRectOptions')!.args[5] as FakePaint).alpha).toBeCloseTo(0.5, 9)
  })

  it('does not reach for the factory at full opacity', () => {
    let made = 0
    composeVideoFrame(fakeCanvas().canvas, {
      ...request({ project: projectOf(clip('a', 10_000_000)) }),
      makePaint: () => {
        made += 1
        return fakePaint(1) as never
      },
    })
    expect(made).toBe(0)
  })
})

describe('the mismatch policy belongs to the caller', () => {
  it('says so, rather than branching on one', () => {
    const raw = readFileSync(join(__dirname, '..', 'src', 'composeFrame.ts'), 'utf8')
    expect(raw, 'the policy is written down').toMatch(/exporter must/i)
    // The prohibition that makes the policy safe to leave outside, asserted
    // against code rather than prose — the doc comment names the mode it
    // refuses, so a raw match would fail on the very sentence that forbids it.
    const body = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
    expect(body).not.toMatch(/'preview'\s*\|\s*'export'/)
    expect(body).not.toMatch(/\bmode\b\s*[?:]/)
  })
})
