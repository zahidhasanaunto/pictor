import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  ANIMATED_MAX_FRAMES,
  animatedFrameAt,
  animatedFrameResourceId,
  compileVideoSceneProgram,
  createVideoProject,
  parseGifFrameSchedule,
  resolveVideoScene,
  validateAnimatedFrameSchedule,
  type AnimatedFrameSchedule,
  type SceneOverlay,
  type VideoOverlay,
  type VideoProject,
} from '../src'

const fixture = (name: string): Uint8Array => new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)))

/** A structurally valid GIF; the parser reads blocks, not pixels. */
function gif(delaysCentiseconds: number[], extraFrames = 0): Uint8Array {
  const bytes: number[] = [
    0x47, 0x49, 0x46, 0x38, 0x39, 0x61, // GIF89a
    0x01, 0x00, 0x01, 0x00, // 1x1
    0x80, 0x00, 0x00, // global table, 2 colours, background
    0x00, 0x00, 0x00, 0xff, 0xff, 0xff, // palette
  ]
  const delays = [...delaysCentiseconds, ...Array.from({ length: extraFrames }, () => 8)]
  for (const delay of delays) {
    bytes.push(
      0x21, 0xf9, 0x04, 0x00, delay & 0xff, (delay >> 8) & 0xff, 0x00, 0x00,
      0x2c, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, // image descriptor
      0x02, 0x02, 0x44, 0x01, 0x00, // LZW min size + one sub-block + terminator
    )
  }
  bytes.push(0x3b)
  return new Uint8Array(bytes)
}

const schedule = (durations: number[]): AnimatedFrameSchedule => ({
  frameCount: durations.length,
  frameDurationsUs: durations,
  loopDurationUs: durations.reduce((sum, value) => sum + value, 0),
})

describe('real catalogue GIF bytes derive the schedule', () => {
  it('reads 12 frames and the file durations from the paw fixture', () => {
    const result = parseGifFrameSchedule(fixture('anim-paw-bounce.gif'))
    expect(result.status).toBe('ready')
    if (result.status !== 'ready') return
    expect(result.schedule.frameCount).toBe(12)
    expect(result.schedule.frameDurationsUs).toHaveLength(12)
    expect(new Set(result.schedule.frameDurationsUs)).toEqual(new Set([70_000]))
    expect(result.schedule.loopDurationUs).toBe(840_000)
    expect(result.schedule.width).toBe(256)
    expect(result.schedule.height).toBe(256)
  })

  it('reads a different loop length from the sparkle fixture', () => {
    const result = parseGifFrameSchedule(fixture('anim-sparkle-twinkle.gif'))
    expect(result.status).toBe('ready')
    if (result.status !== 'ready') return
    expect(result.schedule.frameDurationsUs).toHaveLength(12)
    expect(result.schedule.loopDurationUs).toBe(960_000)
  })

  it('refuses bytes that are not a GIF', () => {
    expect(parseGifFrameSchedule(new Uint8Array([1, 2, 3]))).toEqual({
      status: 'invalid',
      reason: 'not_a_gif',
    })
  })
})

describe('delay normalisation and bounds', () => {
  it('turns a 0 cs and a 1 cs delay into 100 ms', () => {
    const result = parseGifFrameSchedule(gif([0, 1, 8]))
    expect(result.status).toBe('ready')
    if (result.status !== 'ready') return
    expect(result.schedule.frameDurationsUs).toEqual([100_000, 100_000, 80_000])
    expect(result.schedule.loopDurationUs).toBe(280_000)
  })

  it('refuses more than 120 frames by name', () => {
    const result = parseGifFrameSchedule(gif([8], ANIMATED_MAX_FRAMES + 1))
    expect(result).toEqual({ status: 'invalid', reason: 'too_many_frames' })
  })

  it('refuses an eleven-second loop by name', () => {
    const result = validateAnimatedFrameSchedule(schedule(Array.from({ length: 11 }, () => 1_000_000)))
    expect(result).toEqual({ status: 'invalid', reason: 'loop_too_long' })
  })

  it('refuses empty and non-positive schedules', () => {
    expect(validateAnimatedFrameSchedule(schedule([]))).toEqual({ status: 'invalid', reason: 'empty' })
    expect(validateAnimatedFrameSchedule(schedule([0]))).toEqual({
      status: 'invalid',
      reason: 'non_positive_duration',
    })
  })
})

describe('frame selection', () => {
  const s = schedule([100_000, 200_000, 300_000])

  it.each([
    [0, 0],
    [99_999, 0],
    [100_000, 1],
    [299_999, 1],
    [300_000, 2],
    [599_999, 2],
    [600_000, 0],
    [1_200_000, 0],
    [700_000, 1],
    [800_000, 1],
    [1_100_000, 2],
    [-1, 2],
  ])('at %i µs selects frame %i', (time, index) => {
    expect(animatedFrameAt(s, time)).toBe(index)
  })

  it('names a stable resource per frame', () => {
    expect(animatedFrameResourceId('o1', 0)).toBe('o1#f0')
    expect(animatedFrameResourceId('o1', 7)).toBe('o1#f7')
  })
})

const clip = {
  id: 'clip',
  kind: 'video' as const,
  source: 'file:///clip.mp4',
  metadata: { duration: 600_000 },
  sourceIn: 0,
  sourceOut: 600_000,
  speed: 1,
  transform: { x: 0.5, y: 0.5, scale: 1, rotation: 0 },
  opacity: 1,
}

const overlay = (id: string, start: number, duration: number, type = 'text'): VideoOverlay => ({
  id,
  type,
  start,
  duration,
  transform: { x: 0.5, y: 0.5, scale: 1, rotation: 0 },
  opacity: 1,
  data: { note: 'opaque' },
})

const projectOf = (overlays: VideoOverlay[]): VideoProject => ({
  ...createVideoProject(),
  clips: [clip],
  overlays,
})

describe('the resolver selects animated resources', () => {
  const p = projectOf([overlay('anim', 1_000_000, 3_000_000, 'sticker'), overlay('txt', 0, 5_000_000)])
  const s = schedule([100_000, 200_000, 300_000])
  const ids = (time: number) =>
    resolveVideoScene(p, time, { animatedSchedules: { anim: s } }).commands
      .filter((c): c is SceneOverlay => c.op === 'overlay')
      .map((c) => `${c.overlayId}:${c.resourceId}`)

  it.each([
    [0, ['txt:txt']],
    [1_000_000, ['anim:anim#f0', 'txt:txt']],
    [1_100_000, ['anim:anim#f1', 'txt:txt']],
    [1_300_000, ['anim:anim#f2', 'txt:txt']],
    [1_600_000, ['anim:anim#f0', 'txt:txt']],
    [2_200_000, ['anim:anim#f0', 'txt:txt']],
    [2_300_000, ['anim:anim#f1', 'txt:txt']],
    [3_999_999, ['anim:anim#f2', 'txt:txt']],
    [4_000_000, ['txt:txt']],
  ])('at %i µs names %j', (time, expected) => {
    expect(ids(time)).toEqual(expected)
  })

  it('leaves static overlays byte-identical when no schedule is supplied', () => {
    const without = resolveVideoScene(p, 1_100_000).commands
    const withOther = resolveVideoScene(p, 1_100_000, { animatedSchedules: {} }).commands
    expect(withOther).toEqual(without)
    for (const command of without) {
      if (command.op === 'overlay') expect(command.resourceId).not.toContain('#f')
    }
  })
})

describe('the program cuts at every frame boundary', () => {
  const s = schedule([100_000, 200_000, 300_000])
  const p = projectOf([overlay('anim', 0, 600_000, 'sticker'), overlay('txt', 0, 600_000)])
  const program = compileVideoSceneProgram(p, { animatedSchedules: { anim: s } })

  it('covers the timeline exactly once', () => {
    expect(program.segments[0]!.fromUs).toBe(0)
    expect(program.segments[program.segments.length - 1]!.toUs).toBe(600_000)
    for (let i = 1; i < program.segments.length; i += 1) {
      expect(program.segments[i]!.fromUs).toBe(program.segments[i - 1]!.toUs)
    }
  })

  it('has a segment per frame change and the matching resource', () => {
    expect(program.segments.map((segment) => segment.fromUs)).toEqual([0, 100_000, 300_000])
    expect(program.segments[program.segments.length - 1]!.toUs).toBe(600_000)
    const resourceAt = (time: number) => {
      const segment = program.segments.find((item) => time >= item.fromUs && time < item.toUs)!
      return (segment.commands as SceneOverlay[]).find((c) => c.op === 'overlay' && c.overlayId === 'anim')
        ?.resourceId
    }
    expect(resourceAt(0)).toBe('anim#f0')
    expect(resourceAt(100_000)).toBe('anim#f1')
    expect(resourceAt(300_000)).toBe('anim#f2')
  })

  it('keeps the text resource and commands unchanged', () => {
    const withoutAnimation = compileVideoSceneProgram(projectOf([overlay('txt', 0, 600_000)]))
    expect(withoutAnimation.segments).toHaveLength(1)
    const textOnly = withoutAnimation.segments[0]!.commands.find(
      (command) => command.op === 'overlay',
    )
    const textInAnimated = program.segments[0]!.commands.find(
      (command) => command.op === 'overlay' && command.overlayId === 'txt',
    )
    expect(textInAnimated).toMatchObject({ resourceId: 'txt', kind: 'text' })
    expect(textOnly).toMatchObject({ resourceId: 'txt', kind: 'text' })
    expect(withoutAnimation.segments).toHaveLength(1)
  })
})
