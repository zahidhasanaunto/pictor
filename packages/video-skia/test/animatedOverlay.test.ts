import { describe, expect, it, vi } from 'vitest'
import type { AnimatedFrameSchedule, SceneOverlay } from '@pictor-sdk/video-core'
import { animatedFrameResources, createAnimatedImageOverlayRenderer } from '../src/animatedOverlay'
import type { AnimatedFrameResource, DecodedAnimatedImage } from '../src/animatedOverlay'
import type { SkImage } from '@shopify/react-native-skia'
import { createOverlayRegistry } from '../src/overlays'
import { prepareProgramOverlayExports } from '../src/overlayExport'

const schedule: AnimatedFrameSchedule = {
  frameCount: 2,
  frameDurationsUs: [100_000, 200_000],
  loopDurationUs: 300_000,
}

function image(width: number, height: number) {
  return {
    width: () => width,
    height: () => height,
    readPixels: vi.fn(() => new Uint8Array(width * height * 4)),
    dispose: vi.fn(),
  }
}

function decoded(width = 256, height = 256): DecodedAnimatedImage {
  return {
    schedule,
    frames: [image(width, height) as unknown as SkImage, image(width, height) as unknown as SkImage],
    width,
    height,
  }
}

function command(overlayId: string, resourceId: string): SceneOverlay {
  return {
    op: 'overlay',
    overlayId,
    kind: 'sticker',
    resourceId,
    matrix: [1, 0, 0, 1, 0, 0],
    opacity: 1,
    z: 0,
  }
}

describe('the animated renderer runs on the UI runtime', () => {
  it('marks measure and draw as worklets', () => {
    /*
      The composition calls both from inside its own worklet. A plain function
      there is not called at all: Reanimated throws "Tried to synchronously call
      a non-worklet function", which took the whole app down the first time an
      animated sticker reached the preview.
    */
    const renderer = createAnimatedImageOverlayRenderer()
    for (const [name, fn] of Object.entries({
      measure: renderer.measure,
      draw: renderer.draw,
    })) {
      expect(fn.toString(), `${name} must be marked 'worklet'`).toMatch(
        /^[^{]*\{\s*(['"])worklet\1/,
      )
    }
  })
})

describe('the animated renderer stages each distinct frame once', () => {
  it('prepares two frame resources for one overlay and never once per segment', () => {
    const staged: string[] = []
    const sink = {
      stage(bytes: Uint8Array, meta: { resourceId: string; rasterWidth: number; rasterHeight: number }) {
        staged.push(meta.resourceId)
        return { file: `/tmp/${meta.resourceId}`, byteLength: bytes.length, checksum: 7 }
      },
      remove: vi.fn(),
    }
    const renderer = createAnimatedImageOverlayRenderer({ rasterSink: sink })
    const resources = animatedFrameResources('anim', decoded(), { width: 300, height: 300 })
    const plan = prepareProgramOverlayExports(
      {
        segments: [
          { commands: [command('anim', 'anim#f0')] },
          { commands: [command('anim', 'anim#f1')] },
          { commands: [command('anim', 'anim#f0')] },
        ],
      },
      { width: 1080, height: 1920 },
      createOverlayRegistry([renderer]),
      resources,
      1,
    )
    expect(plan.invalid).toHaveLength(0)
    expect(plan.pending).toHaveLength(0)
    expect(plan.resources.map((item) => item.resourceId)).toEqual(['anim#f0', 'anim#f1'])
    expect(staged).toEqual(['anim#f0', 'anim#f1'])
  })

  it('refuses an over-budget batch before writing any sidecar', () => {
    const stage = vi.fn()
    const renderer = createAnimatedImageOverlayRenderer({
      rasterSink: { stage, remove: vi.fn() },
      readPixels: () => null,
    })
    const huge = animatedFrameResources('anim', decoded(10_000, 10_000), {
      width: 1000,
      height: 1000,
    })
    const plan = prepareProgramOverlayExports(
      { segments: [{ commands: [command('anim', 'anim#f0')] }] },
      { width: 1080, height: 1920 },
      createOverlayRegistry([renderer]),
      huge,
      10,
    )
    expect(plan.resources).toHaveLength(0)
    expect(plan.invalid[0]!.reason).toMatch(/animated raster budget exceeded/)
    expect(stage).not.toHaveBeenCalled()
  })

  it('never upsamples past the frame intrinsic size', () => {
    const sink = {
      stage(bytes: Uint8Array) {
        return { file: '/tmp/frame', byteLength: bytes.length, checksum: 1 }
      },
      remove: vi.fn(),
    }
    const renderer = createAnimatedImageOverlayRenderer({ rasterSink: sink })
    const frames = animatedFrameResources('anim', decoded(256, 256), {
      width: 1000,
      height: 1000,
    })
    const plan = prepareProgramOverlayExports(
      { segments: [{ commands: [command('anim', 'anim#f0')] }] },
      { width: 1080, height: 1920 },
      createOverlayRegistry([renderer]),
      frames,
      2,
    )
    expect(plan.resources[0]).toMatchObject({ rasterWidth: 256, rasterHeight: 256 })
    expect(plan.resources[0]!.rasterScale).toBeCloseTo(0.256)
  })

  it('draws the frame the resolver named, not the first frame', () => {
    const renderer = createAnimatedImageOverlayRenderer()
    const frames = animatedFrameResources('anim', decoded(), { width: 300, height: 300 })
    const draws: unknown[] = []
    const canvas = {
      drawImageRectOptions: (...args: unknown[]) => draws.push(args),
    }
    renderer.draw(
      canvas as never,
      'anim',
      frames['anim#f1'],
      { width: 300, height: 300 },
      { projectSize: { width: 1080, height: 1920 }, timeUs: 150_000 },
    )
    expect(draws).toHaveLength(1)
    expect((draws[0] as unknown[])[0]).toBe((frames['anim#f1'] as AnimatedFrameResource).image)
  })
})
