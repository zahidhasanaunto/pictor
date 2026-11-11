import { describe, expect, it } from 'vitest'
import { animatedFrameSignature, composedFrameKeyMatches } from '../src/animatedPreview'
import type { AnimatedFrameSchedule, VideoOverlay } from '@pictor-sdk/video-core'

const schedule: AnimatedFrameSchedule = {
  frameCount: 2,
  frameDurationsUs: [100_000, 200_000],
  loopDurationUs: 300_000,
}

const overlay = (id: string, start: number): VideoOverlay => ({
  id,
  type: 'sticker',
  start,
  duration: 5_000_000,
  transform: { x: 0.5, y: 0.5, scale: 1, rotation: 0 },
  opacity: 1,
  data: {},
})

describe('preview decides to re-record on frame change, not every tick', () => {
  it('does not re-record a static project', () => {
    expect(animatedFrameSignature(undefined, [overlay('text', 0)], 0)).toBe(0)
    expect(animatedFrameSignature(undefined, [overlay('text', 0)], 16_666)).toBe(0)
  })

  it('holds the same signature within one frame and changes at a boundary', () => {
    const schedules = { anim: schedule }
    const overlays = [overlay('anim', 1_000_000)]
    const a = animatedFrameSignature(schedules, overlays, 1_000_000)
    const b = animatedFrameSignature(schedules, overlays, 1_050_000)
    const c = animatedFrameSignature(schedules, overlays, 1_100_000)
    expect(a).toBe(b)
    expect(c).not.toBe(a)
  })

  it('returns to the first frame after a full loop', () => {
    const schedules = { anim: schedule }
    const overlays = [overlay('anim', 0)]
    expect(animatedFrameSignature(schedules, overlays, 300_000)).toBe(
      animatedFrameSignature(schedules, overlays, 0),
    )
  })
})

describe('the composed picture key includes animation', () => {
  const base = {
    stamp: 1,
    generation: 1,
    windowIndex: 0,
    project: {},
    overlayRevision: 0,
    draftKey: 0,
    animatedFrameKey: 0,
    width: 300,
    height: 500,
  }

  it('reuses only when every term matches', () => {
    expect(composedFrameKeyMatches(base, { ...base })).toBe(true)
    expect(composedFrameKeyMatches({ ...base, animatedFrameKey: 1 }, base)).toBe(false)
  })
})
